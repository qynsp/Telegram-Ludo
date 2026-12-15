import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { and, eq, lt } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import { matches, matchPlayers, matchmakingQueue, users } from '../db/schema.ts';
import { verifyPlayerJwt } from './auth.ts';
import {
  getGameSettings,
  handlePlayerForfeitOrTimeout,
  loadMatchState,
  moveTokenForPlayer,
  processExpiredTurn,
  rollDiceForPlayer,
  saveMatchState,
} from './ludoEngine.ts';

let ioInstance: SocketIOServer | null = null;
const userSocketCounts = new Map<number, number>();
let sweeperTimer: NodeJS.Timeout | null = null;

export function getIO(): SocketIOServer {
  if (!ioInstance) {
    throw new Error('Socket.IO not initialized.');
  }
  return ioInstance;
}

export function emitToMatch(matchId: number, event: string, payload: unknown) {
  if (!ioInstance) return;
  ioInstance.to(`match:${matchId}`).emit(event, payload);
}

export function emitToUser(userId: number, event: string, payload: unknown) {
  if (!ioInstance) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

export function emitToRoom(roomCode: string, event: string, payload: unknown) {
  if (!ioInstance) return;
  ioInstance.to(`room:${roomCode.toUpperCase()}`).emit(event, payload);
}

export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  ioInstance = io;

  io.use(async (socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ||
      (socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '');

    const payload = verifyPlayerJwt(token);
    if (!payload) {
      next(new Error('Unauthorized socket connection'));
      return;
    }

    try {
      const db = getDb();
      const rows = await db.select().from(users).where(eq(users.id, payload.sub)).limit(1);
      const user = rows[0];
      if (!user || user.status !== 'active') {
        next(new Error('Account inactive or suspended'));
        return;
      }
      socket.data.userId = user.id;
      socket.data.firstName = user.firstName;
      next();
    } catch {
      next(new Error('Socket auth failed'));
    }
  });

  io.on('connection', async (socket: Socket) => {
    const userId = socket.data.userId as number;
    userSocketCounts.set(userId, (userSocketCounts.get(userId) ?? 0) + 1);
    await socket.join(`user:${userId}`);

    // Reconnect player to any active match automatically
    try {
      const db = getDb();
      const activeRows = await db
        .select({ matchId: matches.id })
        .from(matchPlayers)
        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
        .where(and(eq(matchPlayers.userId, userId), eq(matches.status, 'active')))
        .limit(1);

      if (activeRows[0]) {
        const matchId = activeRows[0].matchId;
        await socket.join(`match:${matchId}`);
        await markPlayerConnectivity(matchId, userId, true);
        const state = await loadMatchState(matchId);
        if (state) {
          socket.emit('match:state', state);
          io.to(`match:${matchId}`).emit('match:state', state);
        }
      }
    } catch (err) {
      console.error('Socket reconnect sync failed:', err);
    }

    socket.on('room:subscribe', async (roomCode: string) => {
      if (typeof roomCode === 'string' && roomCode.trim()) {
        await socket.join(`room:${roomCode.trim().toUpperCase()}`);
      }
    });

    socket.on('room:unsubscribe', async (roomCode: string) => {
      if (typeof roomCode === 'string' && roomCode.trim()) {
        await socket.leave(`room:${roomCode.trim().toUpperCase()}`);
      }
    });

    socket.on('match:join', async (matchId: number) => {
      if (!Number.isInteger(matchId)) return;
      const state = await loadMatchState(matchId);
      if (!state) return;
      const isParticipant = state.players.some((p) => p.userId === userId);
      if (!isParticipant) return;

      await socket.join(`match:${matchId}`);
      await markPlayerConnectivity(matchId, userId, true);
      const refreshed = await loadMatchState(matchId);
      if (refreshed) {
        io.to(`match:${matchId}`).emit('match:state', refreshed);
      }
    });

    socket.on('match:roll', async (payload: { matchId: number }) => {
      if (!payload || !Number.isInteger(payload.matchId)) return;
      const res = await rollDiceForPlayer(payload.matchId, userId);
      if (!res.ok) {
        socket.emit('match:error', { message: res.error });
        return;
      }
      io.to(`match:${payload.matchId}`).emit('match:dice', {
        matchId: payload.matchId,
        userId,
        dice: res.dice,
        noValidMoves: res.noValidMoves,
        threeSixesPenalty: res.threeSixesPenalty,
      });
      io.to(`match:${payload.matchId}`).emit('match:state', res.state);
    });

    socket.on('match:move', async (payload: { matchId: number; tokenIndex: number }) => {
      if (!payload || !Number.isInteger(payload.matchId) || !Number.isInteger(payload.tokenIndex)) {
        return;
      }
      const res = await moveTokenForPlayer(payload.matchId, userId, payload.tokenIndex);
      if (!res.ok) {
        socket.emit('match:error', { message: res.error });
        return;
      }
      io.to(`match:${payload.matchId}`).emit('match:state', res.state);
      if (res.winnerUserId) {
        io.to(`match:${payload.matchId}`).emit('match:completed', {
          matchId: payload.matchId,
          winnerUserId: res.winnerUserId,
          prizePoolCents: res.state.prizePoolCents,
        });
      }
    });

    socket.on('match:resign', async (payload: { matchId: number }) => {
      if (!payload || !Number.isInteger(payload.matchId)) return;
      const res = await handlePlayerForfeitOrTimeout(payload.matchId, userId, 'player_resigned');
      if (!res) return;
      io.to(`match:${payload.matchId}`).emit('match:state', res.state);
      if (res.settled && res.winnerUserId) {
        io.to(`match:${payload.matchId}`).emit('match:completed', {
          matchId: payload.matchId,
          winnerUserId: res.winnerUserId,
          prizePoolCents: res.state.prizePoolCents,
        });
      }
    });

    socket.on('disconnect', async () => {
      const remaining = Math.max(0, (userSocketCounts.get(userId) ?? 1) - 1);
      if (remaining === 0) {
        userSocketCounts.delete(userId);
        try {
          const db = getDb();
          const activeRows = await db
            .select({ matchId: matches.id })
            .from(matchPlayers)
            .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
            .where(and(eq(matchPlayers.userId, userId), eq(matches.status, 'active')))
            .limit(1);

          if (activeRows[0]) {
            const matchId = activeRows[0].matchId;
            await markPlayerConnectivity(matchId, userId, false);
            const state = await loadMatchState(matchId);
            if (state) {
              io.to(`match:${matchId}`).emit('match:state', state);
            }
          }
        } catch (err) {
          console.error('Socket disconnect cleanup error:', err);
        }
      } else {
        userSocketCounts.set(userId, remaining);
      }
    });
  });

  startGameSweeper(io);
  return io;
}

async function markPlayerConnectivity(matchId: number, userId: number, connected: boolean) {
  const db = getDb();
  await db
    .update(matchPlayers)
    .set({
      isConnected: connected,
      disconnectedAt: connected ? null : new Date(),
    })
    .where(and(eq(matchPlayers.matchId, matchId), eq(matchPlayers.userId, userId)));

  const state = await loadMatchState(matchId);
  if (!state) return;
  const target = state.players.find((p) => p.userId === userId);
  if (target) {
    target.isConnected = connected;
    await saveMatchState(state);
  }
}

function startGameSweeper(io: SocketIOServer) {
  if (sweeperTimer) clearInterval(sweeperTimer);

  sweeperTimer = setInterval(async () => {
    try {
      const db = getDb();
      const settings = await getGameSettings();

      // 1. Process expired turn deadlines
      const expiredMatches = await db
        .select({ id: matches.id })
        .from(matches)
        .where(and(eq(matches.status, 'active'), lt(matches.turnDeadlineAt, new Date())));

      for (const m of expiredMatches) {
        const res = await processExpiredTurn(m.id);
        if (res) {
          io.to(`match:${m.id}`).emit('match:state', res.state);
          if (res.settled && res.winnerUserId) {
            io.to(`match:${m.id}`).emit('match:completed', {
              matchId: m.id,
              winnerUserId: res.winnerUserId,
              prizePoolCents: res.state.prizePoolCents,
            });
          }
        }
      }

      // 2. Process disconnect grace period timeouts
      const graceCutoff = new Date(Date.now() - settings.reconnectGraceSeconds * 1000);
      const staleDisconnects = await db
        .select({
          matchId: matchPlayers.matchId,
          userId: matchPlayers.userId,
        })
        .from(matchPlayers)
        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
        .where(
          and(
            eq(matches.status, 'active'),
            eq(matchPlayers.isConnected, false),
            lt(matchPlayers.disconnectedAt, graceCutoff)
          )
        );

      for (const row of staleDisconnects) {
        const res = await handlePlayerForfeitOrTimeout(
          row.matchId,
          row.userId,
          'disconnect_grace'
        );
        if (res) {
          io.to(`match:${row.matchId}`).emit('match:state', res.state);
          if (res.settled && res.winnerUserId) {
            io.to(`match:${row.matchId}`).emit('match:completed', {
              matchId: row.matchId,
              winnerUserId: res.winnerUserId,
              prizePoolCents: res.state.prizePoolCents,
            });
          }
        }
      }

      // 3. Expire stale matchmaking queue entries
      const mmCutoff = new Date(Date.now() - settings.matchmakingTimeoutSeconds * 1000);
      const expiredQueue = await db
        .select({ userId: matchmakingQueue.userId })
        .from(matchmakingQueue)
        .where(lt(matchmakingQueue.createdAt, mmCutoff));

      if (expiredQueue.length > 0) {
        await db.delete(matchmakingQueue).where(lt(matchmakingQueue.createdAt, mmCutoff));
      }

      for (const item of expiredQueue) {
        io.to(`user:${item.userId}`).emit('matchmaking:timeout', {
          message: 'No opponents found within the search window. Try another tier.',
        });
      }
    } catch (err) {
      console.error('Game sweeper error:', err);
    }
  }, 2500);
}
