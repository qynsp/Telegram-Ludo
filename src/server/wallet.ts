import crypto from 'crypto';
import type { Request } from 'express';
import { and, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import {
  wallets,
  walletTransactions,
  deposits,
  withdrawals,
  paymentSettings,
  users,
  matches,
  matchPlayers,
  matchResults,
} from '../db/schema.ts';
import { logAdminAction } from './audit.ts';

export function makeRef(prefix: string): string {
  const short = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${short}`;
}

export async function getPaymentSettings() {
  const db = getDb();
  const rows = await db.select().from(paymentSettings).where(eq(paymentSettings.id, 1)).limit(1);
  if (rows[0]) return rows[0];
  const inserted = await db.insert(paymentSettings).values({ id: 1 }).returning();
  return inserted[0];
}

export async function getWalletByUserId(userId: number) {
  const db = getDb();
  const rows = await db.select().from(wallets).where(eq(wallets.userId, userId)).limit(1);
  if (rows[0]) return rows[0];
  const created = await db
    .insert(wallets)
    .values({ userId, availableCents: 0, reservedCents: 0 })
    .returning();
  return created[0];
}

export async function lockMatchEntry(
  userId: number,
  amountCents: number,
  relatedType: string,
  relatedId: string,
  description: string
) {
  if (amountCents <= 0) {
    return { ok: true as const };
  }
  const db = getDb();

  return db.transaction(async (tx) => {
    const updated = await tx
      .update(wallets)
      .set({
        availableCents: sql`${wallets.availableCents} - ${amountCents}`,
        reservedCents: sql`${wallets.reservedCents} + ${amountCents}`,
        updatedAt: new Date(),
      })
      .where(and(eq(wallets.userId, userId), sql`${wallets.availableCents} >= ${amountCents}`))
      .returning();

    if (!updated[0]) {
      return { ok: false as const, error: 'Insufficient available balance.' };
    }

    const wallet = updated[0];
    await tx.insert(walletTransactions).values({
      userId,
      walletId: wallet.id,
      reference: makeRef('LCK'),
      type: 'match_lock',
      amountCents,
      balanceType: 'reserved',
      direction: 'credit',
      availableAfterCents: wallet.availableCents,
      reservedAfterCents: wallet.reservedCents,
      status: 'completed',
      relatedType,
      relatedId,
      description,
    });

    return { ok: true as const, wallet };
  });
}

export async function unlockMatchEntry(
  userId: number,
  amountCents: number,
  relatedType: string,
  relatedId: string,
  description: string
) {
  if (amountCents <= 0) {
    return { ok: true as const };
  }
  const db = getDb();

  return db.transaction(async (tx) => {
    const updated = await tx
      .update(wallets)
      .set({
        reservedCents: sql`${wallets.reservedCents} - ${amountCents}`,
        availableCents: sql`${wallets.availableCents} + ${amountCents}`,
        updatedAt: new Date(),
      })
      .where(and(eq(wallets.userId, userId), sql`${wallets.reservedCents} >= ${amountCents}`))
      .returning();

    if (!updated[0]) {
      return { ok: false as const, error: 'Reserved funds not found for release.' };
    }

    const wallet = updated[0];
    await tx.insert(walletTransactions).values({
      userId,
      walletId: wallet.id,
      reference: makeRef('ULK'),
      type: 'match_unlock',
      amountCents,
      balanceType: 'available',
      direction: 'credit',
      availableAfterCents: wallet.availableCents,
      reservedAfterCents: wallet.reservedCents,
      status: 'completed',
      relatedType,
      relatedId,
      description,
    });

    return { ok: true as const, wallet };
  });
}

export async function settleCompletedMatch(params: {
  matchId: number;
  winnerUserId: number;
  finalizedBy: 'engine' | 'admin';
  notes?: string;
}) {
  const db = getDb();

  return db.transaction(async (tx) => {
    const existingResult = await tx
      .select()
      .from(matchResults)
      .where(eq(matchResults.matchId, params.matchId))
      .limit(1);
    if (existingResult[0]) {
      return { alreadySettled: true as const, result: existingResult[0] };
    }

    const matchRows = await tx
      .select()
      .from(matches)
      .where(eq(matches.id, params.matchId))
      .limit(1);
    const match = matchRows[0];
    if (!match) {
      throw new Error('Match not found for settlement.');
    }

    const players = await tx
      .select()
      .from(matchPlayers)
      .where(eq(matchPlayers.matchId, params.matchId));

    for (const p of players) {
      if (!p.entrySettled && p.entryLockedCents > 0) {
        const debited = await tx
          .update(wallets)
          .set({
            reservedCents: sql`${wallets.reservedCents} - ${p.entryLockedCents}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wallets.userId, p.userId),
              sql`${wallets.reservedCents} >= ${p.entryLockedCents}`
            )
          )
          .returning();

        if (debited[0]) {
          await tx.insert(walletTransactions).values({
            userId: p.userId,
            walletId: debited[0].id,
            reference: makeRef('ENT'),
            type: 'match_entry_debit',
            amountCents: p.entryLockedCents,
            balanceType: 'reserved',
            direction: 'debit',
            availableAfterCents: debited[0].availableCents,
            reservedAfterCents: debited[0].reservedCents,
            status: 'completed',
            relatedType: 'match',
            relatedId: String(match.id),
            description: `Match ${match.matchCode} entry fee settled`,
          });
        }
      }

      await tx
        .update(matchPlayers)
        .set({
          entrySettled: true,
          finishedRank: p.userId === params.winnerUserId ? 1 : p.finishedRank ?? 2,
        })
        .where(eq(matchPlayers.id, p.id));

      if (p.userId === params.winnerUserId) {
        await tx
          .update(users)
          .set({
            gamesPlayed: sql`${users.gamesPlayed} + 1`,
            gamesWon: sql`${users.gamesWon} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(users.id, p.userId));
      } else {
        await tx
          .update(users)
          .set({
            gamesPlayed: sql`${users.gamesPlayed} + 1`,
            gamesLost: sql`${users.gamesLost} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(users.id, p.userId));
      }
    }

    const payoutCents = match.prizePoolCents;
    if (payoutCents > 0) {
      const credited = await tx
        .update(wallets)
        .set({
          availableCents: sql`${wallets.availableCents} + ${payoutCents}`,
          updatedAt: new Date(),
        })
        .where(eq(wallets.userId, params.winnerUserId))
        .returning();

      if (credited[0]) {
        await tx.insert(walletTransactions).values({
          userId: params.winnerUserId,
          walletId: credited[0].id,
          reference: makeRef('WIN'),
          type: 'match_prize',
          amountCents: payoutCents,
          balanceType: 'available',
          direction: 'credit',
          availableAfterCents: credited[0].availableCents,
          reservedAfterCents: credited[0].reservedCents,
          status: 'completed',
          relatedType: 'match',
          relatedId: String(match.id),
          description: `Winner prize for Match ${match.matchCode}`,
        });
      }
    }

    await tx
      .update(matches)
      .set({
        status: 'completed',
        winnerUserId: params.winnerUserId,
        endedAt: new Date(),
      })
      .where(eq(matches.id, match.id));

    const insertedResult = await tx
      .insert(matchResults)
      .values({
        matchId: match.id,
        winnerUserId: params.winnerUserId,
        prizePoolCents: match.prizePoolCents,
        commissionCents: match.commissionCents,
        payoutCents,
        settlementStatus: 'paid',
        finalizedBy: params.finalizedBy,
        notes: params.notes ?? null,
      })
      .returning();

    return { alreadySettled: false as const, result: insertedResult[0] };
  });
}

export async function cancelAndRefundMatch(params: {
  matchId: number;
  finalizedBy: 'engine' | 'admin';
  notes: string;
}) {
  const db = getDb();

  return db.transaction(async (tx) => {
    const existingResult = await tx
      .select()
      .from(matchResults)
      .where(eq(matchResults.matchId, params.matchId))
      .limit(1);
    if (existingResult[0]) {
      return { alreadySettled: true as const, result: existingResult[0] };
    }

    const matchRows = await tx
      .select()
      .from(matches)
      .where(eq(matches.id, params.matchId))
      .limit(1);
    const match = matchRows[0];
    if (!match) {
      throw new Error('Match not found.');
    }

    const players = await tx
      .select()
      .from(matchPlayers)
      .where(eq(matchPlayers.matchId, params.matchId));

    for (const p of players) {
      if (!p.entrySettled && p.entryLockedCents > 0) {
        const unlocked = await tx
          .update(wallets)
          .set({
            reservedCents: sql`${wallets.reservedCents} - ${p.entryLockedCents}`,
            availableCents: sql`${wallets.availableCents} + ${p.entryLockedCents}`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wallets.userId, p.userId),
              sql`${wallets.reservedCents} >= ${p.entryLockedCents}`
            )
          )
          .returning();

        if (unlocked[0]) {
          await tx.insert(walletTransactions).values({
            userId: p.userId,
            walletId: unlocked[0].id,
            reference: makeRef('RFD'),
            type: 'match_unlock',
            amountCents: p.entryLockedCents,
            balanceType: 'available',
            direction: 'credit',
            availableAfterCents: unlocked[0].availableCents,
            reservedAfterCents: unlocked[0].reservedCents,
            status: 'completed',
            relatedType: 'match',
            relatedId: String(match.id),
            description: `Refund for cancelled Match ${match.matchCode}`,
          });
        }
      }

      await tx
        .update(matchPlayers)
        .set({ entrySettled: true })
        .where(eq(matchPlayers.id, p.id));
    }

    await tx
      .update(matches)
      .set({
        status: 'cancelled',
        endedAt: new Date(),
      })
      .where(eq(matches.id, match.id));

    const insertedResult = await tx
      .insert(matchResults)
      .values({
        matchId: match.id,
        winnerUserId: null,
        prizePoolCents: 0,
        commissionCents: 0,
        payoutCents: 0,
        settlementStatus: 'refunded',
        finalizedBy: params.finalizedBy,
        notes: params.notes,
      })
      .returning();

    return { alreadySettled: false as const, result: insertedResult[0] };
  });
}

export async function createDepositRequest(params: {
  userId: number;
  method: 'telebirr' | 'cbe_birr' | 'voucher';
  amountCents: number;
  transactionRef?: string;
  voucherCode?: string;
  senderPhone?: string;
  screenshotData?: string;
}) {
  const settings = await getPaymentSettings();
  if (!settings.depositsEnabled) {
    return { ok: false as const, status: 403, error: 'Deposits are currently disabled by administration.' };
  }
  if (params.method === 'voucher' && !settings.voucherEnabled) {
    return { ok: false as const, status: 403, error: 'Voucher deposits are currently disabled.' };
  }
  if (params.amountCents < settings.minDepositCents || params.amountCents > settings.maxDepositCents) {
    return {
      ok: false as const,
      status: 400,
      error: `Deposit amount must be between ${(settings.minDepositCents / 100).toFixed(2)} and ${(settings.maxDepositCents / 100).toFixed(2)} ETB.`,
    };
  }

  const db = getDb();
  const cleanTxRef = params.transactionRef?.trim() || null;
  if (cleanTxRef) {
    const dup = await db
      .select({ id: deposits.id })
      .from(deposits)
      .where(
        and(
          eq(deposits.method, params.method),
          eq(deposits.transactionRef, cleanTxRef),
          ne(deposits.status, 'rejected')
        )
      )
      .limit(1);
    if (dup[0]) {
      return {
        ok: false as const,
        status: 409,
        error: 'This transaction reference has already been submitted.',
      };
    }
  }

  try {
    const inserted = await db
      .insert(deposits)
      .values({
        userId: params.userId,
        reference: makeRef('DEP'),
        method: params.method,
        amountCents: params.amountCents,
        transactionRef: cleanTxRef,
        voucherCode: params.voucherCode?.trim() || null,
        senderPhone: params.senderPhone?.trim() || null,
        screenshotData: params.screenshotData || null,
        status: 'pending',
      })
      .returning();

    return { ok: true as const, deposit: inserted[0] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('uq_deposits_active_tx_ref') || msg.includes('unique')) {
      return {
        ok: false as const,
        status: 409,
        error: 'Duplicate transaction reference detected.',
      };
    }
    throw err;
  }
}

export async function reviewDepositRequest(params: {
  depositId: number;
  action: 'approve' | 'reject';
  adminId: number;
  note?: string;
  req?: Request;
}) {
  const db = getDb();

  return db.transaction(async (tx) => {
    const updatedDeposit = await tx
      .update(deposits)
      .set({
        status: params.action === 'approve' ? 'approved' : 'rejected',
        adminId: params.adminId,
        adminNote: params.note?.trim() || null,
        reviewedAt: new Date(),
      })
      .where(and(eq(deposits.id, params.depositId), eq(deposits.status, 'pending')))
      .returning();

    const deposit = updatedDeposit[0];
    if (!deposit) {
      return { ok: false as const, status: 409, error: 'Deposit is already reviewed or not found.' };
    }

    if (params.action === 'approve') {
      const updatedWallet = await tx
        .update(wallets)
        .set({
          availableCents: sql`${wallets.availableCents} + ${deposit.amountCents}`,
          totalDepositedCents: sql`${wallets.totalDepositedCents} + ${deposit.amountCents}`,
          updatedAt: new Date(),
        })
        .where(eq(wallets.userId, deposit.userId))
        .returning();

      const wallet = updatedWallet[0];
      if (!wallet) {
        throw new Error('User wallet missing during deposit approval.');
      }

      await tx.insert(walletTransactions).values({
        userId: deposit.userId,
        walletId: wallet.id,
        reference: makeRef('DPC'),
        type: 'deposit',
        amountCents: deposit.amountCents,
        balanceType: 'available',
        direction: 'credit',
        availableAfterCents: wallet.availableCents,
        reservedAfterCents: wallet.reservedCents,
        status: 'completed',
        relatedType: 'deposit',
        relatedId: deposit.reference,
        description: `Approved ${deposit.method.toUpperCase()} deposit (${deposit.reference})`,
      });
    }

    await logAdminAction({
      adminId: params.adminId,
      action: params.action === 'approve' ? 'deposit.approve' : 'deposit.reject',
      targetType: 'deposit',
      targetId: deposit.id,
      details: {
        reference: deposit.reference,
        amountCents: deposit.amountCents,
        method: deposit.method,
        note: params.note ?? null,
      },
      req: params.req,
    });

    return { ok: true as const, deposit };
  });
}

export async function createWithdrawalRequest(params: {
  userId: number;
  method: 'telebirr' | 'cbe_birr';
  amountCents: number;
  accountNumber: string;
  accountName: string;
}) {
  const settings = await getPaymentSettings();

  if (!settings.realMoneyEnabled) {
    return {
      ok: false as const,
      status: 403,
      error:
        'Cash withdrawals are disabled while operating with non-withdrawable virtual balances pending Ethiopian regulatory approval.',
    };
  }
  if (!settings.withdrawalsEnabled) {
    return { ok: false as const, status: 403, error: 'Withdrawals are currently disabled by administration.' };
  }
  if (
    params.amountCents < settings.minWithdrawalCents ||
    params.amountCents > settings.maxWithdrawalCents
  ) {
    return {
      ok: false as const,
      status: 400,
      error: `Withdrawal amount must be between ${(settings.minWithdrawalCents / 100).toFixed(2)} and ${(settings.maxWithdrawalCents / 100).toFixed(2)} ETB.`,
    };
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const pendingExisting = await tx
      .select({ id: withdrawals.id })
      .from(withdrawals)
      .where(and(eq(withdrawals.userId, params.userId), eq(withdrawals.status, 'pending')))
      .limit(1);

    if (pendingExisting[0]) {
      return {
        ok: false as const,
        status: 409,
        error: 'You already have a pending withdrawal request under review.',
      };
    }

    const updatedWallet = await tx
      .update(wallets)
      .set({
        availableCents: sql`${wallets.availableCents} - ${params.amountCents}`,
        reservedCents: sql`${wallets.reservedCents} + ${params.amountCents}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(wallets.userId, params.userId),
          sql`${wallets.availableCents} >= ${params.amountCents}`
        )
      )
      .returning();

    if (!updatedWallet[0]) {
      return { ok: false as const, status: 400, error: 'Insufficient available balance.' };
    }

    const ref = makeRef('WDR');
    const inserted = await tx
      .insert(withdrawals)
      .values({
        userId: params.userId,
        reference: ref,
        method: params.method,
        amountCents: params.amountCents,
        accountNumber: params.accountNumber.trim(),
        accountName: params.accountName.trim(),
        status: 'pending',
      })
      .returning();

    const wallet = updatedWallet[0];
    await tx.insert(walletTransactions).values({
      userId: params.userId,
      walletId: wallet.id,
      reference: makeRef('WRS'),
      type: 'withdrawal_reserve',
      amountCents: params.amountCents,
      balanceType: 'reserved',
      direction: 'credit',
      availableAfterCents: wallet.availableCents,
      reservedAfterCents: wallet.reservedCents,
      status: 'completed',
      relatedType: 'withdrawal',
      relatedId: ref,
      description: `Reserved for ${params.method.toUpperCase()} withdrawal (${ref})`,
    });

    return { ok: true as const, withdrawal: inserted[0] };
  });
}

export async function reviewWithdrawalRequest(params: {
  withdrawalId: number;
  action: 'approve' | 'paid' | 'reject';
  payoutReference?: string;
  note?: string;
  adminId: number;
  req?: Request;
}) {
  const db = getDb();

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(withdrawals)
      .where(eq(withdrawals.id, params.withdrawalId))
      .limit(1);
    const current = existingRows[0];
    if (!current) {
      return { ok: false as const, status: 404, error: 'Withdrawal request not found.' };
    }

    if (params.action === 'approve') {
      if (current.status !== 'pending') {
        return { ok: false as const, status: 409, error: 'Only pending withdrawals can be approved.' };
      }
      const updated = await tx
        .update(withdrawals)
        .set({
          status: 'approved',
          adminId: params.adminId,
          adminNote: params.note?.trim() || null,
          reviewedAt: new Date(),
        })
        .where(and(eq(withdrawals.id, current.id), eq(withdrawals.status, 'pending')))
        .returning();

      await logAdminAction({
        adminId: params.adminId,
        action: 'withdrawal.approve',
        targetType: 'withdrawal',
        targetId: current.id,
        details: { reference: current.reference, amountCents: current.amountCents },
        req: params.req,
      });

      return { ok: true as const, withdrawal: updated[0] };
    }

    if (params.action === 'paid') {
      if (current.status !== 'pending' && current.status !== 'approved') {
        return { ok: false as const, status: 409, error: 'Withdrawal is already finalized.' };
      }
      const payoutRef = params.payoutReference?.trim();
      if (!payoutRef) {
        return { ok: false as const, status: 400, error: 'Payout reference is required when marking paid.' };
      }

      const updated = await tx
        .update(withdrawals)
        .set({
          status: 'paid',
          payoutReference: payoutRef,
          adminId: params.adminId,
          adminNote: params.note?.trim() || null,
          reviewedAt: new Date(),
        })
        .where(
          and(
            eq(withdrawals.id, current.id),
            sql`${withdrawals.status} IN ('pending', 'approved')`
          )
        )
        .returning();

      if (!updated[0]) {
        return { ok: false as const, status: 409, error: 'Withdrawal already processed.' };
      }

      const updatedWallet = await tx
        .update(wallets)
        .set({
          reservedCents: sql`${wallets.reservedCents} - ${current.amountCents}`,
          totalWithdrawnCents: sql`${wallets.totalWithdrawnCents} + ${current.amountCents}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(wallets.userId, current.userId),
            sql`${wallets.reservedCents} >= ${current.amountCents}`
          )
        )
        .returning();

      if (!updatedWallet[0]) {
        throw new Error('Reserved balance mismatch while finalizing withdrawal.');
      }

      await tx.insert(walletTransactions).values({
        userId: current.userId,
        walletId: updatedWallet[0].id,
        reference: makeRef('WPD'),
        type: 'withdrawal_paid',
        amountCents: current.amountCents,
        balanceType: 'reserved',
        direction: 'debit',
        availableAfterCents: updatedWallet[0].availableCents,
        reservedAfterCents: updatedWallet[0].reservedCents,
        status: 'completed',
        relatedType: 'withdrawal',
        relatedId: current.reference,
        description: `Paid ${current.method.toUpperCase()} withdrawal (Ref: ${payoutRef})`,
      });

      await logAdminAction({
        adminId: params.adminId,
        action: 'withdrawal.paid',
        targetType: 'withdrawal',
        targetId: current.id,
        details: {
          reference: current.reference,
          payoutReference: payoutRef,
          amountCents: current.amountCents,
        },
        req: params.req,
      });

      return { ok: true as const, withdrawal: updated[0] };
    }

    // reject -> release reserved back to available
    if (current.status !== 'pending' && current.status !== 'approved') {
      return { ok: false as const, status: 409, error: 'Withdrawal is already finalized.' };
    }

    const updated = await tx
      .update(withdrawals)
      .set({
        status: 'rejected',
        adminId: params.adminId,
        adminNote: params.note?.trim() || 'Rejected by administration',
        reviewedAt: new Date(),
      })
      .where(
        and(
          eq(withdrawals.id, current.id),
          sql`${withdrawals.status} IN ('pending', 'approved')`
        )
      )
      .returning();

    if (!updated[0]) {
      return { ok: false as const, status: 409, error: 'Withdrawal already processed.' };
    }

    const updatedWallet = await tx
      .update(wallets)
      .set({
        reservedCents: sql`${wallets.reservedCents} - ${current.amountCents}`,
        availableCents: sql`${wallets.availableCents} + ${current.amountCents}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(wallets.userId, current.userId),
          sql`${wallets.reservedCents} >= ${current.amountCents}`
        )
      )
      .returning();

    if (!updatedWallet[0]) {
      throw new Error('Reserved balance mismatch while rejecting withdrawal.');
    }

    await tx.insert(walletTransactions).values({
      userId: current.userId,
      walletId: updatedWallet[0].id,
      reference: makeRef('WRL'),
      type: 'withdrawal_release',
      amountCents: current.amountCents,
      balanceType: 'available',
      direction: 'credit',
      availableAfterCents: updatedWallet[0].availableCents,
      reservedAfterCents: updatedWallet[0].reservedCents,
      status: 'completed',
      relatedType: 'withdrawal',
      relatedId: current.reference,
      description: `Withdrawal rejected and funds released (${current.reference})`,
    });

    await logAdminAction({
      adminId: params.adminId,
      action: 'withdrawal.reject',
      targetType: 'withdrawal',
      targetId: current.id,
      details: {
        reference: current.reference,
        amountCents: current.amountCents,
        note: params.note ?? null,
      },
      req: params.req,
    });

    return { ok: true as const, withdrawal: updated[0] };
  });
}

export async function adminAdjustUserBalance(params: {
  userId: number;
  deltaCents: number;
  reason: string;
  adminId: number;
  req?: Request;
}) {
  if (!params.reason.trim()) {
    return { ok: false as const, status: 400, error: 'Adjustment reason is mandatory.' };
  }
  if (!Number.isInteger(params.deltaCents) || params.deltaCents === 0) {
    return { ok: false as const, status: 400, error: 'Adjustment amount must be non-zero.' };
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const absAmount = Math.abs(params.deltaCents);
    const updatedWallet =
      params.deltaCents > 0
        ? await tx
            .update(wallets)
            .set({
              availableCents: sql`${wallets.availableCents} + ${absAmount}`,
              updatedAt: new Date(),
            })
            .where(eq(wallets.userId, params.userId))
            .returning()
        : await tx
            .update(wallets)
            .set({
              availableCents: sql`${wallets.availableCents} - ${absAmount}`,
              updatedAt: new Date(),
            })
            .where(
              and(eq(wallets.userId, params.userId), sql`${wallets.availableCents} >= ${absAmount}`)
            )
            .returning();

    if (!updatedWallet[0]) {
      return {
        ok: false as const,
        status: 400,
        error: 'Wallet not found or insufficient available balance for debit.',
      };
    }

    const wallet = updatedWallet[0];
    await tx.insert(walletTransactions).values({
      userId: params.userId,
      walletId: wallet.id,
      reference: makeRef('ADJ'),
      type: 'admin_adjustment',
      amountCents: absAmount,
      balanceType: 'available',
      direction: params.deltaCents > 0 ? 'credit' : 'debit',
      availableAfterCents: wallet.availableCents,
      reservedAfterCents: wallet.reservedCents,
      status: 'completed',
      relatedType: 'admin',
      relatedId: String(params.adminId),
      description: `Admin adjustment: ${params.reason.trim()}`,
    });

    await logAdminAction({
      adminId: params.adminId,
      action: 'wallet.adjust',
      targetType: 'user',
      targetId: params.userId,
      details: { deltaCents: params.deltaCents, reason: params.reason.trim() },
      req: params.req,
    });

    return { ok: true as const, wallet };
  });
}
