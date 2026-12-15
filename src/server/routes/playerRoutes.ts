import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../db/index.ts';
import {
  users,
  wallets,
  walletTransactions,
  deposits,
  withdrawals,
  matches,
  matchPlayers,
  matchResults,
  gameRooms,
  roomMembers,
  matchmakingQueue,
} from '../../db/schema.ts';
import {
  isPreviewAuthAllowed,
  requirePlayerAuth,
  signPlayerJwt,
  upsertPlayerFromTelegram,
  verifyTelegramInitData,
  type AuthenticatedPlayerRequest,
} from '../auth.ts';
import {
  createDepositRequest,
  createWithdrawalRequest,
  getPaymentSettings,
  getWalletByUserId,
} from '../wallet.ts';
import { getGameSettings, loadMatchState } from '../ludoEngine.ts';
import {
  cancelQuickMatchmaking,
  createPrivateRoom,
  getActiveMatchForUser,
  getRoomDetails,
  joinPrivateRoom,
  joinQuickMatchmaking,
  leavePrivateRoom,
  startPrivateRoom,
  toggleRoomReady,
  updateRoomSettings,
} from '../matchmaking.ts';
import { emitToRoom, emitToUser } from '../socket.ts';

export const playerRouter = Router();

playerRouter.get('/auth/config', (_req, res) => {
  res.json({
    previewAuthAllowed: isPreviewAuthAllowed(),
    botUsername: process.env.TELEGRAM_BOT_USERNAME?.trim() || null,
  });
});

playerRouter.post('/auth/telegram', async (req, res) => {
  const schema = z.object({ initData: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Telegram initData payload.' });
    return;
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const verified = verifyTelegramInitData(parsed.data.initData, botToken);
  if (!verified.valid) {
    res.status(401).json({ error: verified.error });
    return;
  }

  try {
    const user = await upsertPlayerFromTelegram(verified.user);
    if (user.status !== 'active') {
      res.status(403).json({ error: 'Account is suspended.' });
      return;
    }
    const wallet = await getWalletByUserId(user.id);
    const token = signPlayerJwt(user.id, user.telegramId);
    res.json({ token, user, wallet });
  } catch (err) {
    console.error('Telegram auth error:', err);
    res.status(500).json({ error: 'Failed to authenticate Telegram session.' });
  }
});

playerRouter.post('/auth/preview-session', async (req, res) => {
  if (!isPreviewAuthAllowed()) {
    res.status(403).json({
      error: 'Preview login is disabled in production. Open via Telegram Mini App.',
    });
    return;
  }

  const schema = z.object({
    slot: z.enum(['player1', 'player2', 'player3', 'player4']).default('player1'),
  });
  const parsed = schema.safeParse(req.body ?? {});
  const slot = parsed.success ? parsed.data.slot : 'player1';

  const slotProfiles = {
    player1: { id: 90000001, first_name: 'Abebe', last_name: 'Bekele', username: 'abebe_ludo' },
    player2: { id: 90000002, first_name: 'Tigist', last_name: 'Haile', username: 'tigist_play' },
    player3: { id: 90000003, first_name: 'Dawit', last_name: 'Mekonnen', username: 'dawit_arena' },
    player4: { id: 90000004, first_name: 'Sara', last_name: 'Tadesse', username: 'sara_et' },
  };

  try {
    const profile = slotProfiles[slot];
    const user = await upsertPlayerFromTelegram(profile);
    if (user.status !== 'active') {
      res.status(403).json({ error: 'Preview account is suspended.' });
      return;
    }
    const wallet = await getWalletByUserId(user.id);
    const token = signPlayerJwt(user.id, user.telegramId);
    res.json({ token, user, wallet, previewMode: true });
  } catch (err) {
    console.error('Preview session error:', err);
    res.status(500).json({ error: 'Failed to create preview session.' });
  }
});

playerRouter.get('/me', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const db = getDb();
    const userId = req.player!.id;
    const [userRows, wallet, paySettings, gSettings, activeMatch] = await Promise.all([
      db.select().from(users).where(eq(users.id, userId)).limit(1),
      getWalletByUserId(userId),
      getPaymentSettings(),
      getGameSettings(),
      getActiveMatchForUser(userId),
    ]);

    const roomMembership = await db
      .select({ roomCode: gameRooms.roomCode })
      .from(roomMembers)
      .innerJoin(gameRooms, eq(gameRooms.id, roomMembers.roomId))
      .where(and(eq(roomMembers.userId, userId), eq(gameRooms.status, 'waiting')))
      .limit(1);

    const mmRows = await db
      .select()
      .from(matchmakingQueue)
      .where(eq(matchmakingQueue.userId, userId))
      .limit(1);

    res.json({
      user: userRows[0],
      wallet,
      activeMatchId: activeMatch?.matchId ?? null,
      activeRoomCode: roomMembership[0]?.roomCode ?? null,
      matchmakingTicket: mmRows[0] ?? null,
      paymentSettings: {
        telebirrNumber: paySettings.telebirrNumber,
        telebirrName: paySettings.telebirrName,
        cbeBirrNumber: paySettings.cbeBirrNumber,
        cbeBirrName: paySettings.cbeBirrName,
        voucherEnabled: paySettings.voucherEnabled,
        depositsEnabled: paySettings.depositsEnabled,
        withdrawalsEnabled: paySettings.withdrawalsEnabled,
        realMoneyEnabled: paySettings.realMoneyEnabled,
        minDepositCents: paySettings.minDepositCents,
        maxDepositCents: paySettings.maxDepositCents,
        minWithdrawalCents: paySettings.minWithdrawalCents,
        maxWithdrawalCents: paySettings.maxWithdrawalCents,
        paymentInstructions: paySettings.paymentInstructions,
      },
      gameSettings: gSettings,
    });
  } catch (err) {
    console.error('GET /api/me error:', err);
    res.status(500).json({ error: 'Failed to load profile.' });
  }
});

playerRouter.get('/home', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const db = getDb();
    const userId = req.player!.id;

    const myRecentRows = await db
      .select({
        matchId: matches.id,
        matchCode: matches.matchCode,
        mode: matches.mode,
        maxPlayers: matches.maxPlayers,
        entryFeeCents: matches.entryFeeCents,
        prizePoolCents: matches.prizePoolCents,
        status: matches.status,
        winnerUserId: matches.winnerUserId,
        endedAt: matches.endedAt,
        createdAt: matches.createdAt,
      })
      .from(matchPlayers)
      .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
      .where(eq(matchPlayers.userId, userId))
      .orderBy(desc(matches.createdAt))
      .limit(8);

    const leaderboard = await db
      .select({
        id: users.id,
        username: users.username,
        firstName: users.firstName,
        photoUrl: users.photoUrl,
        gamesPlayed: users.gamesPlayed,
        gamesWon: users.gamesWon,
      })
      .from(users)
      .where(eq(users.status, 'active'))
      .orderBy(desc(users.gamesWon), desc(users.gamesPlayed))
      .limit(10);

    res.json({
      recentMatches: myRecentRows,
      leaderboard,
    });
  } catch (err) {
    console.error('GET /api/home error:', err);
    res.status(500).json({ error: 'Failed to load home feed.' });
  }
});

playerRouter.get('/wallet/ledger', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const db = getDb();
    const userId = req.player!.id;
    const [wallet, txRows, depositRows, withdrawalRows] = await Promise.all([
      getWalletByUserId(userId),
      db
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.userId, userId))
        .orderBy(desc(walletTransactions.createdAt))
        .limit(40),
      db
        .select()
        .from(deposits)
        .where(eq(deposits.userId, userId))
        .orderBy(desc(deposits.createdAt))
        .limit(20),
      db
        .select()
        .from(withdrawals)
        .where(eq(withdrawals.userId, userId))
        .orderBy(desc(withdrawals.createdAt))
        .limit(20),
    ]);

    res.json({
      wallet,
      transactions: txRows,
      deposits: depositRows,
      withdrawals: withdrawalRows,
    });
  } catch (err) {
    console.error('GET /api/wallet/ledger error:', err);
    res.status(500).json({ error: 'Failed to load wallet ledger.' });
  }
});

playerRouter.post('/wallet/deposit', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  const schema = z.object({
    method: z.enum(['telebirr', 'cbe_birr', 'voucher']),
    amountCents: z.number().int().positive(),
    transactionRef: z.string().max(120).optional(),
    voucherCode: z.string().max(120).optional(),
    senderPhone: z.string().max(40).optional(),
    screenshotData: z.string().max(4_500_000).optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid deposit payload.' });
    return;
  }

  const data = parsed.data;
  if (data.method !== 'voucher') {
    if (!data.transactionRef || data.transactionRef.trim().length < 3) {
      res.status(400).json({ error: 'Transaction reference is required.' });
      return;
    }
    if (!data.screenshotData || !/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(data.screenshotData)) {
      res.status(400).json({ error: 'Valid payment screenshot image (PNG/JPG/WEBP) is required.' });
      return;
    }
  } else if (!data.voucherCode || data.voucherCode.trim().length < 4) {
    res.status(400).json({ error: 'Voucher code is required.' });
    return;
  }

  try {
    const result = await createDepositRequest({
      userId: req.player!.id,
      method: data.method,
      amountCents: data.amountCents,
      transactionRef: data.transactionRef,
      voucherCode: data.voucherCode,
      senderPhone: data.senderPhone,
      screenshotData: data.screenshotData,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ deposit: result.deposit });
  } catch (err) {
    console.error('POST /api/wallet/deposit error:', err);
    res.status(500).json({ error: 'Failed to submit deposit request.' });
  }
});

playerRouter.post('/wallet/withdraw', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  const schema = z.object({
    method: z.enum(['telebirr', 'cbe_birr']),
    amountCents: z.number().int().positive(),
    accountNumber: z.string().min(5).max(60),
    accountName: z.string().min(2).max(100),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid withdrawal payload.' });
    return;
  }

  try {
    const result = await createWithdrawalRequest({
      userId: req.player!.id,
      ...parsed.data,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ withdrawal: result.withdrawal });
  } catch (err) {
    console.error('POST /api/wallet/withdraw error:', err);
    res.status(500).json({ error: 'Failed to create withdrawal request.' });
  }
});

playerRouter.post('/matchmaking/join', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  const schema = z.object({
    maxPlayers: z.union([z.literal(2), z.literal(4)]),
    entryFeeCents: z.number().int().nonnegative(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid matchmaking selection.' });
    return;
  }

  try {
    const result = await joinQuickMatchmaking({
      userId: req.player!.id,
      maxPlayers: parsed.data.maxPlayers,
      entryFeeCents: parsed.data.entryFeeCents,
    });

    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        activeMatchId: 'activeMatchId' in result ? result.activeMatchId : undefined,
      });
      return;
    }

    if (result.matched) {
      for (const uid of result.userIds) {
        emitToUser(uid, 'match:found', {
          matchId: result.match.id,
          matchCode: result.match.matchCode,
          state: result.state,
        });
      }
      res.json({
        matched: true,
        matchId: result.match.id,
        matchCode: result.match.matchCode,
        state: result.state,
      });
      return;
    }

    res.json({
      matched: false,
      queuedCount: result.queuedCount,
      needed: result.needed,
    });
  } catch (err) {
    console.error('Matchmaking join error:', err);
    res.status(500).json({ error: 'Matchmaking request failed.' });
  }
});

playerRouter.post('/matchmaking/cancel', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    await cancelQuickMatchmaking(req.player!.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Matchmaking cancel error:', err);
    res.status(500).json({ error: 'Failed to cancel matchmaking.' });
  }
});

playerRouter.post('/rooms', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  const schema = z.object({
    maxPlayers: z.union([z.literal(2), z.literal(4)]),
    entryFeeCents: z.number().int().nonnegative(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid room configuration.' });
    return;
  }

  try {
    const result = await createPrivateRoom({
      userId: req.player!.id,
      maxPlayers: parsed.data.maxPlayers,
      entryFeeCents: parsed.data.entryFeeCents,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ room: result.room });
  } catch (err) {
    console.error('Create room error:', err);
    res.status(500).json({ error: 'Failed to create private room.' });
  }
});

playerRouter.get('/rooms/:code', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const room = await getRoomDetails(String(req.params.code));
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    res.json({ room });
  } catch (err) {
    console.error('Get room error:', err);
    res.status(500).json({ error: 'Failed to load room.' });
  }
});

playerRouter.post('/rooms/:code/join', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const result = await joinPrivateRoom({
      userId: req.player!.id,
      roomCode: String(req.params.code),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    emitToRoom(result.room.roomCode, 'room:updated', result.room);
    res.json({ room: result.room });
  } catch (err) {
    console.error('Join room error:', err);
    res.status(500).json({ error: 'Failed to join room.' });
  }
});

playerRouter.post('/rooms/:code/ready', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const result = await toggleRoomReady({
      userId: req.player!.id,
      roomCode: String(req.params.code),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    emitToRoom(result.room.roomCode, 'room:updated', result.room);
    res.json({ room: result.room });
  } catch (err) {
    console.error('Toggle ready error:', err);
    res.status(500).json({ error: 'Failed to update ready state.' });
  }
});

playerRouter.patch('/rooms/:code/settings', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  const schema = z.object({
    maxPlayers: z.union([z.literal(2), z.literal(4)]).optional(),
    entryFeeCents: z.number().int().nonnegative().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid room settings.' });
    return;
  }

  try {
    const result = await updateRoomSettings({
      userId: req.player!.id,
      roomCode: String(req.params.code),
      ...parsed.data,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    emitToRoom(result.room.roomCode, 'room:updated', result.room);
    res.json({ room: result.room });
  } catch (err) {
    console.error('Update room settings error:', err);
    res.status(500).json({ error: 'Failed to update room settings.' });
  }
});

playerRouter.post('/rooms/:code/leave', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const code = String(req.params.code).toUpperCase();
    const result = await leavePrivateRoom({
      userId: req.player!.id,
      roomCode: code,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (result.room) {
      emitToRoom(code, 'room:updated', result.room);
    } else {
      emitToRoom(code, 'room:closed', { roomCode: code });
    }
    res.json({ ok: true, closed: result.closed });
  } catch (err) {
    console.error('Leave room error:', err);
    res.status(500).json({ error: 'Failed to leave room.' });
  }
});

playerRouter.post('/rooms/:code/start', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const code = String(req.params.code).toUpperCase();
    const result = await startPrivateRoom({
      userId: req.player!.id,
      roomCode: code,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    for (const uid of result.userIds) {
      emitToUser(uid, 'match:found', {
        matchId: result.match.id,
        matchCode: result.match.matchCode,
        state: result.state,
      });
    }
    emitToRoom(code, 'match:found', {
      matchId: result.match.id,
      matchCode: result.match.matchCode,
      state: result.state,
    });

    res.json({ matchId: result.match.id, state: result.state });
  } catch (err) {
    console.error('Start room error:', err);
    res.status(500).json({ error: 'Failed to start private room match.' });
  }
});

playerRouter.get('/matches/:id', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  const matchId = Number(req.params.id);
  if (!Number.isInteger(matchId) || matchId <= 0) {
    res.status(400).json({ error: 'Invalid match ID.' });
    return;
  }

  try {
    const state = await loadMatchState(matchId);
    if (!state) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const isParticipant = state.players.some((p) => p.userId === req.player!.id);
    if (!isParticipant) {
      res.status(403).json({ error: 'You are not a participant in this match.' });
      return;
    }
    res.json({ state });
  } catch (err) {
    console.error('GET /api/matches/:id error:', err);
    res.status(500).json({ error: 'Failed to fetch match state.' });
  }
});

playerRouter.get('/history', requirePlayerAuth, async (req: AuthenticatedPlayerRequest, res) => {
  try {
    const db = getDb();
    const userId = req.player!.id;

    const myMatches = await db
      .select({
        id: matches.id,
        matchCode: matches.matchCode,
        mode: matches.mode,
        maxPlayers: matches.maxPlayers,
        entryFeeCents: matches.entryFeeCents,
        prizePoolCents: matches.prizePoolCents,
        commissionCents: matches.commissionCents,
        status: matches.status,
        winnerUserId: matches.winnerUserId,
        startedAt: matches.startedAt,
        endedAt: matches.endedAt,
        seatIndex: matchPlayers.seatIndex,
        color: matchPlayers.color,
        finishedRank: matchPlayers.finishedRank,
      })
      .from(matchPlayers)
      .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
      .where(eq(matchPlayers.userId, userId))
      .orderBy(desc(matches.createdAt))
      .limit(30);

    const matchIds = myMatches.map((m) => m.id);
    const resultsRows =
      matchIds.length > 0
        ? await db.select().from(matchResults).where(inArray(matchResults.matchId, matchIds))
        : [];
    const resultsMap = new Map(resultsRows.map((r) => [r.matchId, r]));

    res.json({
      matches: myMatches.map((m) => ({
        ...m,
        settlement: resultsMap.get(m.id) ?? null,
      })),
    });
  } catch (err) {
    console.error('GET /api/history error:', err);
    res.status(500).json({ error: 'Failed to load match history.' });
  }
});
