import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { getDb } from '../../db/index.ts';
import {
  adminUsers,
  adminAuditLogs,
  users,
  wallets,
  walletTransactions,
  deposits,
  withdrawals,
  paymentSettings,
  gameSettings,
  matches,
  matchPlayers,
  matchResults,
} from '../../db/schema.ts';
import {
  hashPassword,
  requireAdminAuth,
  signAdminJwt,
  verifyPassword,
  type AuthenticatedAdminRequest,
} from '../auth.ts';
import {
  adminAdjustUserBalance,
  cancelAndRefundMatch,
  getPaymentSettings,
  reviewDepositRequest,
  reviewWithdrawalRequest,
} from '../wallet.ts';
import { getGameSettings, getMatchEvents, loadMatchState } from '../ludoEngine.ts';
import { logAdminAction } from '../audit.ts';
import { emitToMatch } from '../socket.ts';

export const adminRouter = Router();

adminRouter.get('/auth/status', async (_req, res) => {
  try {
    const db = getDb();
    const countRows = await db.select({ count: sql<number>`COUNT(*)` }).from(adminUsers);
    const adminCount = Number(countRows[0]?.count ?? 0);
    const envConfigured = Boolean(process.env.ADMIN_INITIAL_PASSWORD?.trim());
    res.json({
      needsBootstrap: adminCount === 0 && !envConfigured,
      hasEnvOverride: envConfigured,
    });
  } catch (err) {
    console.error('Admin auth status error:', err);
    res.status(500).json({ error: 'Failed to inspect admin status.' });
  }
});

adminRouter.post('/auth/bootstrap', async (req, res) => {
  const schema = z.object({
    username: z.string().min(3).max(40).regex(/^[a-zA-Z0-9_.-]+$/),
    password: z.string().min(8).max(128),
    email: z.string().email().optional().or(z.literal('')),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid username (3+ chars) and password (8+ chars).' });
    return;
  }

  if (process.env.ADMIN_INITIAL_PASSWORD?.trim()) {
    res.status(403).json({ error: 'Admin bootstrap is disabled because environment credentials are configured.' });
    return;
  }

  try {
    const db = getDb();
    const created = await db.transaction(async (tx) => {
      const existing = await tx.select({ id: adminUsers.id }).from(adminUsers).limit(1);
      if (existing.length > 0) {
        return null;
      }
      const inserted = await tx
        .insert(adminUsers)
        .values({
          username: parsed.data.username.toLowerCase(),
          email: parsed.data.email || null,
          passwordHash: hashPassword(parsed.data.password),
          role: 'super_admin',
          status: 'active',
          lastLoginAt: new Date(),
        })
        .returning();
      return inserted[0];
    });

    if (!created) {
      res.status(409).json({ error: 'Admin account already exists. Please sign in.' });
      return;
    }

    await logAdminAction({
      adminId: created.id,
      action: 'admin.bootstrap',
      targetType: 'admin_user',
      targetId: created.id,
      details: { username: created.username },
      req,
    });

    const token = signAdminJwt(created.id, created.username, created.role);
    res.status(201).json({
      token,
      admin: { id: created.id, username: created.username, role: created.role },
    });
  } catch (err) {
    console.error('Admin bootstrap error:', err);
    res.status(500).json({ error: 'Failed to claim admin account.' });
  }
});

adminRouter.post('/auth/login', async (req, res) => {
  const schema = z.object({
    username: z.string().min(1),
    password: z.string().min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Username and password are required.' });
    return;
  }

  try {
    const db = getDb();
    const uname = parsed.data.username.trim().toLowerCase();
    const rows = await db.select().from(adminUsers).where(eq(adminUsers.username, uname)).limit(1);
    const admin = rows[0];

    if (!admin || !verifyPassword(parsed.data.password, admin.passwordHash)) {
      res.status(401).json({ error: 'Invalid admin credentials.' });
      return;
    }
    if (admin.status !== 'active') {
      res.status(403).json({ error: 'Admin account is disabled.' });
      return;
    }

    await db
      .update(adminUsers)
      .set({ lastLoginAt: new Date() })
      .where(eq(adminUsers.id, admin.id));

    await logAdminAction({
      adminId: admin.id,
      action: 'admin.login',
      targetType: 'admin_user',
      targetId: admin.id,
      req,
    });

    const token = signAdminJwt(admin.id, admin.username, admin.role);
    res.json({
      token,
      admin: { id: admin.id, username: admin.username, role: admin.role },
    });
  } catch (err) {
    console.error('Admin login error:', err);
    res.status(500).json({ error: 'Admin login failed.' });
  }
});

adminRouter.use(requireAdminAuth);

adminRouter.get('/me', (req: AuthenticatedAdminRequest, res) => {
  res.json({ admin: req.admin });
});

adminRouter.get('/overview', async (_req, res) => {
  try {
    const db = getDb();
    const activeCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      userCounts,
      activeUserCounts,
      matchCounts,
      completedMatchCounts,
      activeMatchCounts,
      pendingDepCounts,
      pendingWdrCounts,
      commissionRows,
      recentAudits,
    ] = await Promise.all([
      db.select({ count: sql<number>`COUNT(*)` }).from(users),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(users)
        .where(sql`${users.lastActiveAt} >= ${activeCutoff}`),
      db.select({ count: sql<number>`COUNT(*)` }).from(matches),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(matches)
        .where(eq(matches.status, 'completed')),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(matches)
        .where(eq(matches.status, 'active')),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(deposits)
        .where(eq(deposits.status, 'pending')),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(withdrawals)
        .where(eq(withdrawals.status, 'pending')),
      db
        .select({
          totalCommission: sql<number>`COALESCE(SUM(${matchResults.commissionCents}), 0)`,
        })
        .from(matchResults)
        .where(eq(matchResults.settlementStatus, 'paid')),
      db
        .select({
          id: adminAuditLogs.id,
          action: adminAuditLogs.action,
          targetType: adminAuditLogs.targetType,
          targetId: adminAuditLogs.targetId,
          detailsJson: adminAuditLogs.detailsJson,
          createdAt: adminAuditLogs.createdAt,
          adminUsername: adminUsers.username,
        })
        .from(adminAuditLogs)
        .innerJoin(adminUsers, eq(adminUsers.id, adminAuditLogs.adminId))
        .orderBy(desc(adminAuditLogs.createdAt))
        .limit(15),
    ]);

    res.json({
      metrics: {
        totalUsers: Number(userCounts[0]?.count ?? 0),
        activePlayers24h: Number(activeUserCounts[0]?.count ?? 0),
        totalMatches: Number(matchCounts[0]?.count ?? 0),
        completedMatches: Number(completedMatchCounts[0]?.count ?? 0),
        activeMatches: Number(activeMatchCounts[0]?.count ?? 0),
        pendingDeposits: Number(pendingDepCounts[0]?.count ?? 0),
        pendingWithdrawals: Number(pendingWdrCounts[0]?.count ?? 0),
        totalCommissionCents: Number(commissionRows[0]?.totalCommission ?? 0),
      },
      recentAudits,
    });
  } catch (err) {
    console.error('Admin overview error:', err);
    res.status(500).json({ error: 'Failed to load admin overview.' });
  }
});

adminRouter.get('/deposits', async (req, res) => {
  try {
    const db = getDb();
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';

    const baseQuery = db
      .select({
        id: deposits.id,
        reference: deposits.reference,
        userId: deposits.userId,
        method: deposits.method,
        amountCents: deposits.amountCents,
        transactionRef: deposits.transactionRef,
        voucherCode: deposits.voucherCode,
        senderPhone: deposits.senderPhone,
        screenshotData: deposits.screenshotData,
        status: deposits.status,
        adminId: deposits.adminId,
        adminNote: deposits.adminNote,
        reviewedAt: deposits.reviewedAt,
        createdAt: deposits.createdAt,
        username: users.username,
        firstName: users.firstName,
        telegramId: users.telegramId,
      })
      .from(deposits)
      .innerJoin(users, eq(users.id, deposits.userId));

    const rows =
      statusFilter !== 'all'
        ? await baseQuery
            .where(eq(deposits.status, statusFilter))
            .orderBy(desc(deposits.createdAt))
            .limit(100)
        : await baseQuery.orderBy(desc(deposits.createdAt)).limit(100);

    res.json({ deposits: rows });
  } catch (err) {
    console.error('Admin deposits error:', err);
    res.status(500).json({ error: 'Failed to load deposits.' });
  }
});

adminRouter.post('/deposits/:id/review', async (req: AuthenticatedAdminRequest, res) => {
  const depositId = Number(req.params.id);
  const schema = z.object({
    action: z.enum(['approve', 'reject']),
    note: z.string().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(depositId) || !parsed.success) {
    res.status(400).json({ error: 'Invalid deposit review request.' });
    return;
  }

  try {
    const result = await reviewDepositRequest({
      depositId,
      action: parsed.data.action,
      adminId: req.admin!.id,
      note: parsed.data.note,
      req,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ deposit: result.deposit });
  } catch (err) {
    console.error('Admin deposit review error:', err);
    res.status(500).json({ error: 'Failed to process deposit review.' });
  }
});

adminRouter.get('/withdrawals', async (req, res) => {
  try {
    const db = getDb();
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';

    const baseQuery = db
      .select({
        id: withdrawals.id,
        reference: withdrawals.reference,
        userId: withdrawals.userId,
        method: withdrawals.method,
        amountCents: withdrawals.amountCents,
        accountNumber: withdrawals.accountNumber,
        accountName: withdrawals.accountName,
        status: withdrawals.status,
        payoutReference: withdrawals.payoutReference,
        adminId: withdrawals.adminId,
        adminNote: withdrawals.adminNote,
        reviewedAt: withdrawals.reviewedAt,
        createdAt: withdrawals.createdAt,
        username: users.username,
        firstName: users.firstName,
        telegramId: users.telegramId,
      })
      .from(withdrawals)
      .innerJoin(users, eq(users.id, withdrawals.userId));

    const rows =
      statusFilter !== 'all'
        ? await baseQuery
            .where(eq(withdrawals.status, statusFilter))
            .orderBy(desc(withdrawals.createdAt))
            .limit(100)
        : await baseQuery.orderBy(desc(withdrawals.createdAt)).limit(100);

    res.json({ withdrawals: rows });
  } catch (err) {
    console.error('Admin withdrawals error:', err);
    res.status(500).json({ error: 'Failed to load withdrawals.' });
  }
});

adminRouter.post('/withdrawals/:id/review', async (req: AuthenticatedAdminRequest, res) => {
  const withdrawalId = Number(req.params.id);
  const schema = z.object({
    action: z.enum(['approve', 'paid', 'reject']),
    payoutReference: z.string().max(120).optional(),
    note: z.string().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(withdrawalId) || !parsed.success) {
    res.status(400).json({ error: 'Invalid withdrawal review payload.' });
    return;
  }

  try {
    const result = await reviewWithdrawalRequest({
      withdrawalId,
      action: parsed.data.action,
      payoutReference: parsed.data.payoutReference,
      note: parsed.data.note,
      adminId: req.admin!.id,
      req,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ withdrawal: result.withdrawal });
  } catch (err) {
    console.error('Admin withdrawal review error:', err);
    res.status(500).json({ error: 'Failed to process withdrawal review.' });
  }
});

adminRouter.get('/players', async (req, res) => {
  try {
    const db = getDb();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const base = db
      .select({
        id: users.id,
        telegramId: users.telegramId,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        status: users.status,
        gamesPlayed: users.gamesPlayed,
        gamesWon: users.gamesWon,
        gamesLost: users.gamesLost,
        lastActiveAt: users.lastActiveAt,
        createdAt: users.createdAt,
        availableCents: wallets.availableCents,
        reservedCents: wallets.reservedCents,
      })
      .from(users)
      .leftJoin(wallets, eq(wallets.userId, users.id));

    const rows = q
      ? await base
          .where(
            or(
              ilike(users.username, `%${q}%`),
              ilike(users.firstName, `%${q}%`),
              ilike(users.telegramId, `%${q}%`)
            )
          )
          .orderBy(desc(users.createdAt))
          .limit(60)
      : await base.orderBy(desc(users.createdAt)).limit(60);

    res.json({ players: rows });
  } catch (err) {
    console.error('Admin players error:', err);
    res.status(500).json({ error: 'Failed to search players.' });
  }
});

adminRouter.get('/players/:id', async (req, res) => {
  const playerId = Number(req.params.id);
  if (!Number.isInteger(playerId)) {
    res.status(400).json({ error: 'Invalid player ID.' });
    return;
  }

  try {
    const db = getDb();
    const [playerRows, walletRows, txRows, matchRows] = await Promise.all([
      db.select().from(users).where(eq(users.id, playerId)).limit(1),
      db.select().from(wallets).where(eq(wallets.userId, playerId)).limit(1),
      db
        .select()
        .from(walletTransactions)
        .where(eq(walletTransactions.userId, playerId))
        .orderBy(desc(walletTransactions.createdAt))
        .limit(40),
      db
        .select({
          id: matches.id,
          matchCode: matches.matchCode,
          mode: matches.mode,
          entryFeeCents: matches.entryFeeCents,
          prizePoolCents: matches.prizePoolCents,
          status: matches.status,
          winnerUserId: matches.winnerUserId,
          createdAt: matches.createdAt,
        })
        .from(matchPlayers)
        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
        .where(eq(matchPlayers.userId, playerId))
        .orderBy(desc(matches.createdAt))
        .limit(20),
    ]);

    if (!playerRows[0]) {
      res.status(404).json({ error: 'Player not found.' });
      return;
    }

    res.json({
      player: playerRows[0],
      wallet: walletRows[0] ?? null,
      transactions: txRows,
      matches: matchRows,
    });
  } catch (err) {
    console.error('Admin player detail error:', err);
    res.status(500).json({ error: 'Failed to load player details.' });
  }
});

adminRouter.post('/players/:id/status', async (req: AuthenticatedAdminRequest, res) => {
  const playerId = Number(req.params.id);
  const schema = z.object({
    status: z.enum(['active', 'suspended']),
    reason: z.string().min(3).max(300),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(playerId) || !parsed.success) {
    res.status(400).json({ error: 'Status and reason are required.' });
    return;
  }

  try {
    const db = getDb();
    const updated = await db
      .update(users)
      .set({ status: parsed.data.status, updatedAt: new Date() })
      .where(eq(users.id, playerId))
      .returning();

    if (!updated[0]) {
      res.status(404).json({ error: 'Player not found.' });
      return;
    }

    await logAdminAction({
      adminId: req.admin!.id,
      action: parsed.data.status === 'suspended' ? 'player.suspend' : 'player.reactivate',
      targetType: 'user',
      targetId: playerId,
      details: { reason: parsed.data.reason },
      req,
    });

    res.json({ player: updated[0] });
  } catch (err) {
    console.error('Admin player status error:', err);
    res.status(500).json({ error: 'Failed to update player status.' });
  }
});

adminRouter.post('/players/:id/adjust-balance', async (req: AuthenticatedAdminRequest, res) => {
  const playerId = Number(req.params.id);
  const schema = z.object({
    deltaCents: z.number().int().refine((n) => n !== 0),
    reason: z.string().min(3).max(300),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(playerId) || !parsed.success) {
    res.status(400).json({ error: 'Non-zero adjustment and reason are required.' });
    return;
  }

  try {
    const result = await adminAdjustUserBalance({
      userId: playerId,
      deltaCents: parsed.data.deltaCents,
      reason: parsed.data.reason,
      adminId: req.admin!.id,
      req,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ wallet: result.wallet });
  } catch (err) {
    console.error('Admin balance adjust error:', err);
    res.status(500).json({ error: 'Failed to adjust balance.' });
  }
});

adminRouter.get('/matches', async (req, res) => {
  try {
    const db = getDb();
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const rows =
      statusFilter !== 'all'
        ? await db
            .select()
            .from(matches)
            .where(eq(matches.status, statusFilter))
            .orderBy(desc(matches.createdAt))
            .limit(80)
        : await db.select().from(matches).orderBy(desc(matches.createdAt)).limit(80);

    res.json({ matches: rows });
  } catch (err) {
    console.error('Admin matches error:', err);
    res.status(500).json({ error: 'Failed to load matches.' });
  }
});

adminRouter.get('/matches/:id', async (req, res) => {
  const matchId = Number(req.params.id);
  if (!Number.isInteger(matchId)) {
    res.status(400).json({ error: 'Invalid match ID.' });
    return;
  }

  try {
    const db = getDb();
    const [matchRows, players, state, events, resultRows] = await Promise.all([
      db.select().from(matches).where(eq(matches.id, matchId)).limit(1),
      db
        .select({
          userId: matchPlayers.userId,
          seatIndex: matchPlayers.seatIndex,
          color: matchPlayers.color,
          entryLockedCents: matchPlayers.entryLockedCents,
          entrySettled: matchPlayers.entrySettled,
          isConnected: matchPlayers.isConnected,
          finishedRank: matchPlayers.finishedRank,
          username: users.username,
          firstName: users.firstName,
        })
        .from(matchPlayers)
        .innerJoin(users, eq(users.id, matchPlayers.userId))
        .where(eq(matchPlayers.matchId, matchId)),
      loadMatchState(matchId),
      getMatchEvents(matchId),
      db.select().from(matchResults).where(eq(matchResults.matchId, matchId)).limit(1),
    ]);

    if (!matchRows[0]) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    res.json({
      match: matchRows[0],
      players,
      state,
      events,
      result: resultRows[0] ?? null,
    });
  } catch (err) {
    console.error('Admin match detail error:', err);
    res.status(500).json({ error: 'Failed to load match details.' });
  }
});

adminRouter.post('/matches/:id/dispute', async (req: AuthenticatedAdminRequest, res) => {
  const matchId = Number(req.params.id);
  const schema = z.object({ reason: z.string().min(3).max(300) });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(matchId) || !parsed.success) {
    res.status(400).json({ error: 'Dispute reason is required.' });
    return;
  }

  try {
    const db = getDb();
    const updated = await db
      .update(matches)
      .set({ status: 'disputed' })
      .where(and(eq(matches.id, matchId), eq(matches.status, 'active')))
      .returning();

    if (!updated[0]) {
      res.status(409).json({ error: 'Only active matches can be flagged as disputed.' });
      return;
    }

    await logAdminAction({
      adminId: req.admin!.id,
      action: 'match.dispute',
      targetType: 'match',
      targetId: matchId,
      details: { reason: parsed.data.reason },
      req,
    });

    res.json({ match: updated[0] });
  } catch (err) {
    console.error('Admin match dispute error:', err);
    res.status(500).json({ error: 'Failed to flag disputed match.' });
  }
});

adminRouter.post('/matches/:id/cancel', async (req: AuthenticatedAdminRequest, res) => {
  const matchId = Number(req.params.id);
  const schema = z.object({ reason: z.string().min(3).max(300) });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(matchId) || !parsed.success) {
    res.status(400).json({ error: 'Cancellation reason is required.' });
    return;
  }

  try {
    const resCancel = await cancelAndRefundMatch({
      matchId,
      finalizedBy: 'admin',
      notes: parsed.data.reason,
    });

    await logAdminAction({
      adminId: req.admin!.id,
      action: 'match.cancel_refund',
      targetType: 'match',
      targetId: matchId,
      details: { reason: parsed.data.reason, alreadySettled: resCancel.alreadySettled },
      req,
    });

    emitToMatch(matchId, 'match:cancelled', {
      matchId,
      reason: parsed.data.reason,
    });

    res.json({ result: resCancel.result });
  } catch (err) {
    console.error('Admin cancel match error:', err);
    res.status(500).json({ error: 'Failed to cancel and refund match.' });
  }
});

adminRouter.get('/settings/payment', async (_req, res) => {
  try {
    const settings = await getPaymentSettings();
    res.json({ settings });
  } catch (err) {
    console.error('GET payment settings error:', err);
    res.status(500).json({ error: 'Failed to load payment settings.' });
  }
});

adminRouter.put('/settings/payment', async (req: AuthenticatedAdminRequest, res) => {
  const schema = z.object({
    telebirrNumber: z.string().min(4).max(40),
    telebirrName: z.string().min(2).max(80),
    cbeBirrNumber: z.string().min(4).max(40),
    cbeBirrName: z.string().min(2).max(80),
    voucherEnabled: z.boolean(),
    depositsEnabled: z.boolean(),
    withdrawalsEnabled: z.boolean(),
    realMoneyEnabled: z.boolean(),
    minDepositCents: z.number().int().positive(),
    maxDepositCents: z.number().int().positive(),
    minWithdrawalCents: z.number().int().positive(),
    maxWithdrawalCents: z.number().int().positive(),
    paymentInstructions: z.string().min(5).max(1000),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment settings payload.' });
    return;
  }

  try {
    const db = getDb();
    const updated = await db
      .update(paymentSettings)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
        updatedByAdminId: req.admin!.id,
      })
      .where(eq(paymentSettings.id, 1))
      .returning();

    await logAdminAction({
      adminId: req.admin!.id,
      action: 'settings.payment.update',
      targetType: 'payment_settings',
      targetId: 1,
      details: parsed.data,
      req,
    });

    res.json({ settings: updated[0] });
  } catch (err) {
    console.error('PUT payment settings error:', err);
    res.status(500).json({ error: 'Failed to update payment settings.' });
  }
});

adminRouter.get('/settings/game', async (_req, res) => {
  try {
    const settings = await getGameSettings();
    res.json({ settings });
  } catch (err) {
    console.error('GET game settings error:', err);
    res.status(500).json({ error: 'Failed to load game settings.' });
  }
});

adminRouter.put('/settings/game', async (req: AuthenticatedAdminRequest, res) => {
  const schema = z.object({
    entryTiersJson: z.array(z.number().int().nonnegative()).min(1).max(12),
    twoPlayerEnabled: z.boolean(),
    fourPlayerEnabled: z.boolean(),
    commissionPercent: z.number().int().min(0).max(40),
    winnerPayoutMode: z.enum(['winner_takes_all']),
    minEntryCents: z.number().int().nonnegative(),
    maxEntryCents: z.number().int().positive(),
    turnTimeoutSeconds: z.number().int().min(10).max(120),
    reconnectGraceSeconds: z.number().int().min(15).max(300),
    matchmakingTimeoutSeconds: z.number().int().min(15).max(300),
    maxConcurrentPlayers: z.number().int().min(10).max(10000),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid game settings payload.' });
    return;
  }

  try {
    const db = getDb();
    const updated = await db
      .update(gameSettings)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
        updatedByAdminId: req.admin!.id,
      })
      .where(eq(gameSettings.id, 1))
      .returning();

    await logAdminAction({
      adminId: req.admin!.id,
      action: 'settings.game.update',
      targetType: 'game_settings',
      targetId: 1,
      details: parsed.data,
      req,
    });

    res.json({ settings: updated[0] });
  } catch (err) {
    console.error('PUT game settings error:', err);
    res.status(500).json({ error: 'Failed to update game settings.' });
  }
});

adminRouter.get('/audit-logs', async (_req, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: adminAuditLogs.id,
        action: adminAuditLogs.action,
        targetType: adminAuditLogs.targetType,
        targetId: adminAuditLogs.targetId,
        detailsJson: adminAuditLogs.detailsJson,
        ipAddress: adminAuditLogs.ipAddress,
        createdAt: adminAuditLogs.createdAt,
        adminUsername: adminUsers.username,
      })
      .from(adminAuditLogs)
      .innerJoin(adminUsers, eq(adminUsers.id, adminAuditLogs.adminId))
      .orderBy(desc(adminAuditLogs.createdAt))
      .limit(100);

    res.json({ logs: rows });
  } catch (err) {
    console.error('Admin audit logs error:', err);
    res.status(500).json({ error: 'Failed to load audit logs.' });
  }
});
