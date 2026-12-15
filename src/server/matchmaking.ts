import crypto from 'crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import {
  gameRooms,
  roomMembers,
  matchmakingQueue,
  matches,
  matchPlayers,
  gameStates,
  gameEvents,
  users,
  wallets,
  walletTransactions,
} from '../db/schema.ts';
import { getSeatColors, type LudoGameState, type PlayerTokensState } from '../shared/ludo.ts';
import { computePrizeBreakdown, getGameSettings } from './ludoEngine.ts';
import { getWalletByUserId, makeRef } from './wallet.ts';

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_CHARS[crypto.randomInt(0, ROOM_CHARS.length)];
  }
  return code;
}

export async function getActiveMatchForUser(userId: number) {
  const db = getDb();
  const rows = await db
    .select({
      matchId: matches.id,
      matchCode: matches.matchCode,
      status: matches.status,
    })
    .from(matchPlayers)
    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
    .where(and(eq(matchPlayers.userId, userId), eq(matches.status, 'active')))
    .limit(1);

  return rows[0] ?? null;
}

export async function createMatchFromParticipants(params: {
  mode: 'quick' | 'private';
  roomId: number | null;
  maxPlayers: 2 | 4;
  entryFeeCents: number;
  userIds: number[];
}) {
  const settings = await getGameSettings();
  const db = getDb();
  const colors = getSeatColors(params.maxPlayers);
  const { commissionCents, prizePoolCents } = computePrizeBreakdown(
    params.entryFeeCents,
    params.userIds.length,
    settings.commissionPercent
  );

  return db.transaction(async (tx) => {
    const userRows = await tx
      .select()
      .from(users)
      .where(inArray(users.id, params.userIds));

    const userMap = new Map(userRows.map((u) => [u.id, u]));
    const matchCode = makeRef('MCH');

    // Lock entry fee atomically for each participant
    if (params.entryFeeCents > 0) {
      for (const uid of params.userIds) {
        const locked = await tx
          .update(wallets)
          .set({
            availableCents: sql`${wallets.availableCents} - ${params.entryFeeCents}`,
            reservedCents: sql`${wallets.reservedCents} + ${params.entryFeeCents}`,
            updatedAt: new Date(),
          })
          .where(
            and(eq(wallets.userId, uid), sql`${wallets.availableCents} >= ${params.entryFeeCents}`)
          )
          .returning();

        if (!locked[0]) {
          throw new Error(`INSUFFICIENT_FUNDS:${uid}`);
        }

        await tx.insert(walletTransactions).values({
          userId: uid,
          walletId: locked[0].id,
          reference: makeRef('LCK'),
          type: 'match_lock',
          amountCents: params.entryFeeCents,
          balanceType: 'reserved',
          direction: 'credit',
          availableAfterCents: locked[0].availableCents,
          reservedAfterCents: locked[0].reservedCents,
          status: 'completed',
          relatedType: 'match',
          relatedId: matchCode,
          description: `Locked entry for Match ${matchCode}`,
        });
      }
    }

    const firstUserId = params.userIds[0];
    const deadline = new Date(Date.now() + settings.turnTimeoutSeconds * 1000);

    const insertedMatches = await tx
      .insert(matches)
      .values({
        matchCode,
        roomId: params.roomId,
        mode: params.mode,
        maxPlayers: params.maxPlayers,
        entryFeeCents: params.entryFeeCents,
        prizePoolCents,
        commissionCents,
        status: 'active',
        currentTurnUserId: firstUserId,
        turnDeadlineAt: deadline,
      })
      .returning();

    const match = insertedMatches[0];
    const playerStates: PlayerTokensState[] = [];

    for (let i = 0; i < params.userIds.length; i++) {
      const uid = params.userIds[i];
      const u = userMap.get(uid);
      if (!u) throw new Error('User missing while creating match.');

      const color = colors[i];
      await tx.insert(matchPlayers).values({
        matchId: match.id,
        userId: uid,
        seatIndex: i,
        color,
        entryLockedCents: params.entryFeeCents,
        entrySettled: false,
        isReady: true,
        isConnected: true,
      });

      playerStates.push({
        userId: uid,
        username: u.username,
        firstName: u.firstName,
        photoUrl: u.photoUrl,
        seatIndex: i,
        color,
        tokens: [-1, -1, -1, -1],
        isConnected: true,
        consecutiveTimeouts: 0,
        forfeited: false,
      });
    }

    const initialState: LudoGameState = {
      matchId: match.id,
      matchCode,
      mode: params.mode,
      maxPlayers: params.maxPlayers,
      entryFeeCents: params.entryFeeCents,
      prizePoolCents,
      commissionCents,
      phase: 'waiting_roll',
      turnNumber: 1,
      currentTurnIndex: 0,
      currentTurnUserId: firstUserId,
      lastDice: null,
      consecutiveSixes: 0,
      validTokenIndices: [],
      winnerUserId: null,
      turnDeadlineAt: deadline.toISOString(),
      players: playerStates,
      lastActionSummary: `Match started! ${playerStates[0].firstName} rolls first.`,
    };

    await tx.insert(gameStates).values({
      matchId: match.id,
      stateJson: initialState as unknown as Record<string, unknown>,
      turnNumber: 1,
      phase: 'waiting_roll',
      lastDice: null,
      consecutiveSixes: 0,
    });

    await tx.insert(gameEvents).values({
      matchId: match.id,
      seq: 1,
      userId: firstUserId,
      eventType: 'match_started',
      payloadJson: {
        mode: params.mode,
        maxPlayers: params.maxPlayers,
        entryFeeCents: params.entryFeeCents,
        prizePoolCents,
        players: params.userIds,
      },
    });

    if (params.roomId) {
      await tx
        .update(gameRooms)
        .set({ status: 'in_game', updatedAt: new Date() })
        .where(eq(gameRooms.id, params.roomId));
    }

    return { match, state: initialState };
  });
}

export async function joinQuickMatchmaking(params: {
  userId: number;
  maxPlayers: 2 | 4;
  entryFeeCents: number;
}) {
  const settings = await getGameSettings();
  if (params.maxPlayers === 2 && !settings.twoPlayerEnabled) {
    return { ok: false as const, status: 403, error: '2-player matches are currently disabled.' };
  }
  if (params.maxPlayers === 4 && !settings.fourPlayerEnabled) {
    return { ok: false as const, status: 403, error: '4-player matches are currently disabled.' };
  }

  const allowedTiers = settings.entryTiersJson ?? [];
  if (
    !allowedTiers.includes(params.entryFeeCents) ||
    params.entryFeeCents < settings.minEntryCents ||
    params.entryFeeCents > settings.maxEntryCents
  ) {
    return { ok: false as const, status: 400, error: 'Selected entry tier is not available.' };
  }

  const activeMatch = await getActiveMatchForUser(params.userId);
  if (activeMatch) {
    return {
      ok: false as const,
      status: 409,
      error: 'You are already in an active match.',
      activeMatchId: activeMatch.matchId,
    };
  }

  const wallet = await getWalletByUserId(params.userId);
  if (wallet.availableCents < params.entryFeeCents) {
    return {
      ok: false as const,
      status: 400,
      error: 'Insufficient available balance for this entry tier.',
    };
  }

  const db = getDb();
  await db
    .insert(matchmakingQueue)
    .values({
      userId: params.userId,
      maxPlayers: params.maxPlayers,
      entryFeeCents: params.entryFeeCents,
      status: 'searching',
    })
    .onConflictDoUpdate({
      target: matchmakingQueue.userId,
      set: {
        maxPlayers: params.maxPlayers,
        entryFeeCents: params.entryFeeCents,
        status: 'searching',
        createdAt: new Date(),
      },
    });

  // Check if enough players are waiting in this bucket
  const waitingRows = await db
    .select()
    .from(matchmakingQueue)
    .where(
      and(
        eq(matchmakingQueue.status, 'searching'),
        eq(matchmakingQueue.maxPlayers, params.maxPlayers),
        eq(matchmakingQueue.entryFeeCents, params.entryFeeCents)
      )
    )
    .orderBy(asc(matchmakingQueue.createdAt))
    .limit(params.maxPlayers);

  if (waitingRows.length < params.maxPlayers) {
    return {
      ok: true as const,
      matched: false as const,
      queuedCount: waitingRows.length,
      needed: params.maxPlayers,
    };
  }

  const candidateIds = waitingRows.map((r) => r.userId);

  try {
    const created = await createMatchFromParticipants({
      mode: 'quick',
      roomId: null,
      maxPlayers: params.maxPlayers,
      entryFeeCents: params.entryFeeCents,
      userIds: candidateIds,
    });

    await db.delete(matchmakingQueue).where(inArray(matchmakingQueue.userId, candidateIds));

    return {
      ok: true as const,
      matched: true as const,
      match: created.match,
      state: created.state,
      userIds: candidateIds,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.startsWith('INSUFFICIENT_FUNDS:')) {
      const badUid = Number(msg.split(':')[1]);
      await db.delete(matchmakingQueue).where(eq(matchmakingQueue.userId, badUid));
      if (badUid === params.userId) {
        return { ok: false as const, status: 400, error: 'Insufficient available balance.' };
      }
      return {
        ok: true as const,
        matched: false as const,
        queuedCount: waitingRows.length - 1,
        needed: params.maxPlayers,
      };
    }
    throw err;
  }
}

export async function cancelQuickMatchmaking(userId: number) {
  const db = getDb();
  await db.delete(matchmakingQueue).where(eq(matchmakingQueue.userId, userId));
  return { ok: true as const };
}

export async function getRoomDetails(roomCode: string) {
  const db = getDb();
  const roomRows = await db
    .select()
    .from(gameRooms)
    .where(eq(gameRooms.roomCode, roomCode.toUpperCase()))
    .limit(1);
  const room = roomRows[0];
  if (!room) return null;

  const members = await db
    .select({
      userId: roomMembers.userId,
      seatIndex: roomMembers.seatIndex,
      isReady: roomMembers.isReady,
      joinedAt: roomMembers.joinedAt,
      username: users.username,
      firstName: users.firstName,
      photoUrl: users.photoUrl,
    })
    .from(roomMembers)
    .innerJoin(users, eq(users.id, roomMembers.userId))
    .where(eq(roomMembers.roomId, room.id))
    .orderBy(asc(roomMembers.seatIndex));

  const colors = getSeatColors((room.maxPlayers === 4 ? 4 : 2) as 2 | 4);
  return {
    ...room,
    members: members.map((m) => ({
      ...m,
      color: colors[m.seatIndex] ?? 'red',
      isOwner: m.userId === room.ownerUserId,
    })),
  };
}

export async function createPrivateRoom(params: {
  userId: number;
  maxPlayers: 2 | 4;
  entryFeeCents: number;
}) {
  const settings = await getGameSettings();
  if (params.maxPlayers === 2 && !settings.twoPlayerEnabled) {
    return { ok: false as const, status: 403, error: '2-player rooms are disabled.' };
  }
  if (params.maxPlayers === 4 && !settings.fourPlayerEnabled) {
    return { ok: false as const, status: 403, error: '4-player rooms are disabled.' };
  }
  if (params.entryFeeCents < settings.minEntryCents || params.entryFeeCents > settings.maxEntryCents) {
    return { ok: false as const, status: 400, error: 'Entry fee outside configured limits.' };
  }

  const activeMatch = await getActiveMatchForUser(params.userId);
  if (activeMatch) {
    return { ok: false as const, status: 409, error: 'Finish your active match before creating a room.' };
  }

  const wallet = await getWalletByUserId(params.userId);
  if (wallet.availableCents < params.entryFeeCents) {
    return { ok: false as const, status: 400, error: 'Insufficient balance for this room entry fee.' };
  }

  const db = getDb();
  let roomCode = generateRoomCode();
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await db
      .select({ id: gameRooms.id })
      .from(gameRooms)
      .where(eq(gameRooms.roomCode, roomCode))
      .limit(1);
    if (!existing[0]) break;
    roomCode = generateRoomCode();
  }

  const room = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(gameRooms)
      .values({
        roomCode,
        ownerUserId: params.userId,
        mode: 'private',
        maxPlayers: params.maxPlayers,
        entryFeeCents: params.entryFeeCents,
        status: 'waiting',
        settingsJson: { turnTimeoutSeconds: settings.turnTimeoutSeconds },
      })
      .returning();

    await tx.insert(roomMembers).values({
      roomId: inserted[0].id,
      userId: params.userId,
      seatIndex: 0,
      isReady: true,
    });

    return inserted[0];
  });

  const details = await getRoomDetails(room.roomCode);
  return { ok: true as const, room: details! };
}

export async function joinPrivateRoom(params: { userId: number; roomCode: string }) {
  const activeMatch = await getActiveMatchForUser(params.userId);
  if (activeMatch) {
    return { ok: false as const, status: 409, error: 'You already have an active match.' };
  }

  const db = getDb();
  const code = params.roomCode.trim().toUpperCase();
  const roomRows = await db.select().from(gameRooms).where(eq(gameRooms.roomCode, code)).limit(1);
  const room = roomRows[0];

  if (!room) {
    return { ok: false as const, status: 404, error: 'Private room not found.' };
  }
  if (room.status !== 'waiting') {
    return { ok: false as const, status: 409, error: 'This room is no longer accepting players.' };
  }

  const existingMembers = await db
    .select()
    .from(roomMembers)
    .where(eq(roomMembers.roomId, room.id))
    .orderBy(asc(roomMembers.seatIndex));

  if (existingMembers.some((m) => m.userId === params.userId)) {
    const details = await getRoomDetails(code);
    return { ok: true as const, room: details! };
  }

  if (existingMembers.length >= room.maxPlayers) {
    return { ok: false as const, status: 409, error: 'Room is full.' };
  }

  const wallet = await getWalletByUserId(params.userId);
  if (wallet.availableCents < room.entryFeeCents) {
    return {
      ok: false as const,
      status: 400,
      error: 'Insufficient available balance for this room entry fee.',
    };
  }

  const usedSeats = new Set(existingMembers.map((m) => m.seatIndex));
  let openSeat = 0;
  while (usedSeats.has(openSeat)) openSeat++;

  await db.insert(roomMembers).values({
    roomId: room.id,
    userId: params.userId,
    seatIndex: openSeat,
    isReady: false,
  });

  const details = await getRoomDetails(code);
  return { ok: true as const, room: details! };
}

export async function toggleRoomReady(params: { userId: number; roomCode: string }) {
  const db = getDb();
  const code = params.roomCode.trim().toUpperCase();
  const roomRows = await db.select().from(gameRooms).where(eq(gameRooms.roomCode, code)).limit(1);
  const room = roomRows[0];
  if (!room || room.status !== 'waiting') {
    return { ok: false as const, status: 404, error: 'Waiting room not found.' };
  }

  const memRows = await db
    .select()
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.userId, params.userId)))
    .limit(1);
  if (!memRows[0]) {
    return { ok: false as const, status: 403, error: 'You are not seated in this room.' };
  }

  await db
    .update(roomMembers)
    .set({ isReady: !memRows[0].isReady })
    .where(eq(roomMembers.id, memRows[0].id));

  const details = await getRoomDetails(code);
  return { ok: true as const, room: details! };
}

export async function updateRoomSettings(params: {
  userId: number;
  roomCode: string;
  maxPlayers?: 2 | 4;
  entryFeeCents?: number;
}) {
  const db = getDb();
  const settings = await getGameSettings();
  const code = params.roomCode.trim().toUpperCase();
  const roomRows = await db.select().from(gameRooms).where(eq(gameRooms.roomCode, code)).limit(1);
  const room = roomRows[0];
  if (!room || room.status !== 'waiting') {
    return { ok: false as const, status: 404, error: 'Waiting room not found.' };
  }
  if (room.ownerUserId !== params.userId) {
    return { ok: false as const, status: 403, error: 'Only the room owner can modify settings.' };
  }

  const members = await db.select().from(roomMembers).where(eq(roomMembers.roomId, room.id));
  const nextMax = params.maxPlayers ?? (room.maxPlayers as 2 | 4);
  if (nextMax < members.length) {
    return { ok: false as const, status: 400, error: 'Cannot reduce seats below current players.' };
  }
  const nextFee = params.entryFeeCents ?? room.entryFeeCents;
  if (nextFee < settings.minEntryCents || nextFee > settings.maxEntryCents) {
    return { ok: false as const, status: 400, error: 'Entry fee outside allowed range.' };
  }

  await db
    .update(gameRooms)
    .set({
      maxPlayers: nextMax,
      entryFeeCents: nextFee,
      updatedAt: new Date(),
    })
    .where(eq(gameRooms.id, room.id));

  const details = await getRoomDetails(code);
  return { ok: true as const, room: details! };
}

export async function leavePrivateRoom(params: { userId: number; roomCode: string }) {
  const db = getDb();
  const code = params.roomCode.trim().toUpperCase();
  const roomRows = await db.select().from(gameRooms).where(eq(gameRooms.roomCode, code)).limit(1);
  const room = roomRows[0];
  if (!room) {
    return { ok: false as const, status: 404, error: 'Room not found.' };
  }
  if (room.status !== 'waiting') {
    return { ok: false as const, status: 409, error: 'Match already started.' };
  }

  await db
    .delete(roomMembers)
    .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.userId, params.userId)));

  const remaining = await db
    .select()
    .from(roomMembers)
    .where(eq(roomMembers.roomId, room.id))
    .orderBy(asc(roomMembers.seatIndex));

  if (remaining.length === 0) {
    await db
      .update(gameRooms)
      .set({ status: 'closed', updatedAt: new Date() })
      .where(eq(gameRooms.id, room.id));
    return { ok: true as const, closed: true as const, room: null };
  }

  if (room.ownerUserId === params.userId) {
    await db
      .update(gameRooms)
      .set({ ownerUserId: remaining[0].userId, updatedAt: new Date() })
      .where(eq(gameRooms.id, room.id));
    await db
      .update(roomMembers)
      .set({ isReady: true })
      .where(eq(roomMembers.id, remaining[0].id));
  }

  const details = await getRoomDetails(code);
  return { ok: true as const, closed: false as const, room: details! };
}

export async function startPrivateRoom(params: { userId: number; roomCode: string }) {
  const db = getDb();
  const code = params.roomCode.trim().toUpperCase();
  const roomRows = await db.select().from(gameRooms).where(eq(gameRooms.roomCode, code)).limit(1);
  const room = roomRows[0];
  if (!room || room.status !== 'waiting') {
    return { ok: false as const, status: 404, error: 'Waiting room not found.' };
  }
  if (room.ownerUserId !== params.userId) {
    return { ok: false as const, status: 403, error: 'Only the room owner can start the match.' };
  }

  const members = await db
    .select()
    .from(roomMembers)
    .where(eq(roomMembers.roomId, room.id))
    .orderBy(asc(roomMembers.seatIndex));

  if (members.length < 2) {
    return { ok: false as const, status: 400, error: 'At least 2 players are required to start.' };
  }
  if (room.maxPlayers === 4 && members.length !== 4 && members.length !== 2) {
    return {
      ok: false as const,
      status: 400,
      error: 'A 4-player room needs 4 players (or switch room format to 2-player).',
    };
  }
  if (members.some((m) => !m.isReady)) {
    return { ok: false as const, status: 400, error: 'All seated players must be ready.' };
  }

  const effectiveMax = (members.length === 2 ? 2 : 4) as 2 | 4;
  try {
    const created = await createMatchFromParticipants({
      mode: 'private',
      roomId: room.id,
      maxPlayers: effectiveMax,
      entryFeeCents: room.entryFeeCents,
      userIds: members.map((m) => m.userId),
    });

    return {
      ok: true as const,
      match: created.match,
      state: created.state,
      userIds: members.map((m) => m.userId),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.startsWith('INSUFFICIENT_FUNDS:')) {
      return {
        ok: false as const,
        status: 400,
        error: 'One of the players no longer has sufficient available balance.',
      };
    }
    throw err;
  }
}
