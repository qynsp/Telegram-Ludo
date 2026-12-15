import crypto from 'crypto';
import { eq, asc, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import { matches, matchPlayers, gameStates, gameEvents, gameSettings } from '../db/schema.ts';
import {
  type LudoColor,
  type LudoGameState,
  type PlayerTokensState,
  SAFE_TRACK_INDICES,
  getGlobalTrackIndex,
  getValidTokenIndices,
} from '../shared/ludo.ts';
import { settleCompletedMatch } from './wallet.ts';

export async function getGameSettings() {
  const db = getDb();
  const rows = await db.select().from(gameSettings).where(eq(gameSettings.id, 1)).limit(1);
  if (rows[0]) return rows[0];
  const inserted = await db.insert(gameSettings).values({ id: 1 }).returning();
  return inserted[0];
}

export function computePrizeBreakdown(
  entryFeeCents: number,
  playerCount: number,
  commissionPercent: number
) {
  const grossPool = entryFeeCents * playerCount;
  const commissionCents = Math.floor((grossPool * commissionPercent) / 100);
  const prizePoolCents = grossPool - commissionCents;
  return { grossPool, commissionCents, prizePoolCents };
}

function advanceTurnIndex(players: PlayerTokensState[], currentIndex: number): number {
  const total = players.length;
  for (let offset = 1; offset <= total; offset++) {
    const candidate = (currentIndex + offset) % total;
    if (!players[candidate].forfeited) {
      return candidate;
    }
  }
  return currentIndex;
}

async function appendGameEvent(
  matchId: number,
  userId: number | null,
  eventType: string,
  payload: Record<string, unknown>
) {
  const db = getDb();
  const lastRows = await db
    .select({ maxSeq: sql<number>`COALESCE(MAX(${gameEvents.seq}), 0)` })
    .from(gameEvents)
    .where(eq(gameEvents.matchId, matchId));
  const nextSeq = Number(lastRows[0]?.maxSeq ?? 0) + 1;

  await db.insert(gameEvents).values({
    matchId,
    seq: nextSeq,
    userId,
    eventType,
    payloadJson: payload,
  });
}

export async function loadMatchState(matchId: number): Promise<LudoGameState | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(gameStates)
    .where(eq(gameStates.matchId, matchId))
    .limit(1);
  if (!rows[0]) return null;
  return rows[0].stateJson as unknown as LudoGameState;
}

export async function saveMatchState(state: LudoGameState) {
  const db = getDb();
  await db
    .update(gameStates)
    .set({
      stateJson: state as unknown as Record<string, unknown>,
      turnNumber: state.turnNumber,
      phase: state.phase,
      lastDice: state.lastDice,
      consecutiveSixes: state.consecutiveSixes,
      updatedAt: new Date(),
    })
    .where(eq(gameStates.matchId, state.matchId));

  await db
    .update(matches)
    .set({
      currentTurnUserId: state.phase === 'completed' ? null : state.currentTurnUserId,
      turnDeadlineAt: state.turnDeadlineAt ? new Date(state.turnDeadlineAt) : null,
    })
    .where(eq(matches.id, state.matchId));
}

export async function rollDiceForPlayer(matchId: number, userId: number) {
  const settings = await getGameSettings();
  const state = await loadMatchState(matchId);
  if (!state) {
    return { ok: false as const, error: 'Match state not found.' };
  }
  if (state.phase === 'completed') {
    return { ok: false as const, error: 'Match has already ended.' };
  }
  if (state.currentTurnUserId !== userId) {
    return { ok: false as const, error: 'Not your turn.' };
  }
  if (state.phase !== 'waiting_roll') {
    return { ok: false as const, error: 'Dice already rolled. Select a valid token to move.' };
  }

  const dice = crypto.randomInt(1, 7);
  const currentPlayer = state.players[state.currentTurnIndex];
  currentPlayer.consecutiveTimeouts = 0;

  let nextSixes = dice === 6 ? state.consecutiveSixes + 1 : 0;

  // Classic 3-consecutive-sixes rule forfeits the turn
  if (nextSixes >= 3) {
    const nextIdx = advanceTurnIndex(state.players, state.currentTurnIndex);
    const nextPlayer = state.players[nextIdx];
    const deadline = new Date(Date.now() + settings.turnTimeoutSeconds * 1000).toISOString();

    state.lastDice = dice;
    state.consecutiveSixes = 0;
    state.validTokenIndices = [];
    state.currentTurnIndex = nextIdx;
    state.currentTurnUserId = nextPlayer.userId;
    state.phase = 'waiting_roll';
    state.turnNumber += 1;
    state.turnDeadlineAt = deadline;
    state.lastActionSummary = `${currentPlayer.firstName} rolled three 6s in a row — turn passes to ${nextPlayer.firstName}.`;

    await saveMatchState(state);
    await appendGameEvent(matchId, userId, 'dice_rolled_three_sixes', {
      dice,
      nextTurnUserId: nextPlayer.userId,
    });

    return {
      ok: true as const,
      dice,
      noValidMoves: true,
      threeSixesPenalty: true,
      state,
    };
  }

  const validTokenIndices = getValidTokenIndices(currentPlayer.tokens, dice);

  if (validTokenIndices.length === 0) {
    const nextIdx = advanceTurnIndex(state.players, state.currentTurnIndex);
    const nextPlayer = state.players[nextIdx];
    const deadline = new Date(Date.now() + settings.turnTimeoutSeconds * 1000).toISOString();

    state.lastDice = dice;
    state.consecutiveSixes = 0;
    state.validTokenIndices = [];
    state.currentTurnIndex = nextIdx;
    state.currentTurnUserId = nextPlayer.userId;
    state.phase = 'waiting_roll';
    state.turnNumber += 1;
    state.turnDeadlineAt = deadline;
    state.lastActionSummary = `${currentPlayer.firstName} rolled ${dice} with no valid moves.`;

    await saveMatchState(state);
    await appendGameEvent(matchId, userId, 'dice_rolled_no_moves', {
      dice,
      nextTurnUserId: nextPlayer.userId,
    });

    return {
      ok: true as const,
      dice,
      noValidMoves: true,
      threeSixesPenalty: false,
      state,
    };
  }

  const deadline = new Date(Date.now() + settings.turnTimeoutSeconds * 1000).toISOString();
  state.lastDice = dice;
  state.consecutiveSixes = nextSixes;
  state.validTokenIndices = validTokenIndices;
  state.phase = 'waiting_move';
  state.turnDeadlineAt = deadline;
  state.lastActionSummary = `${currentPlayer.firstName} rolled ${dice}. Choose a token.`;

  await saveMatchState(state);
  await appendGameEvent(matchId, userId, 'dice_rolled', {
    dice,
    validTokenIndices,
  });

  return {
    ok: true as const,
    dice,
    noValidMoves: false,
    threeSixesPenalty: false,
    state,
  };
}

export async function moveTokenForPlayer(matchId: number, userId: number, tokenIndex: number) {
  const settings = await getGameSettings();
  const state = await loadMatchState(matchId);
  if (!state) {
    return { ok: false as const, error: 'Match state not found.' };
  }
  if (state.phase === 'completed') {
    return { ok: false as const, error: 'Match has already ended.' };
  }
  if (state.currentTurnUserId !== userId) {
    return { ok: false as const, error: 'Not your turn.' };
  }
  if (state.phase !== 'waiting_move' || state.lastDice === null) {
    return { ok: false as const, error: 'You must roll the dice before moving a token.' };
  }
  if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex > 3) {
    return { ok: false as const, error: 'Invalid token index.' };
  }
  if (!state.validTokenIndices.includes(tokenIndex)) {
    return { ok: false as const, error: 'Selected token cannot make a legal move.' };
  }

  const dice = state.lastDice;
  const player = state.players[state.currentTurnIndex];
  player.consecutiveTimeouts = 0;

  const oldProgress = player.tokens[tokenIndex];
  const newProgress = oldProgress === -1 ? 0 : oldProgress + dice;
  player.tokens[tokenIndex] = newProgress;

  // Check captures on shared outer track (0..50)
  const captured: Array<{ userId: number; color: LudoColor; tokenIndex: number }> = [];
  if (newProgress >= 0 && newProgress <= 50) {
    const landedTrackIdx = getGlobalTrackIndex(player.color, newProgress);
    if (landedTrackIdx !== null && !SAFE_TRACK_INDICES.has(landedTrackIdx)) {
      for (const other of state.players) {
        if (other.userId === player.userId || other.forfeited) continue;
        for (let tIdx = 0; tIdx < 4; tIdx++) {
          const otherPos = other.tokens[tIdx];
          if (otherPos >= 0 && otherPos <= 50) {
            const otherTrackIdx = getGlobalTrackIndex(other.color, otherPos);
            if (otherTrackIdx === landedTrackIdx) {
              other.tokens[tIdx] = -1;
              captured.push({ userId: other.userId, color: other.color, tokenIndex: tIdx });
            }
          }
        }
      }
    }
  }

  const reachedHome = newProgress === 56;
  const allFinished = player.tokens.every((pos) => pos === 56);

  if (allFinished) {
    state.phase = 'completed';
    state.winnerUserId = player.userId;
    state.validTokenIndices = [];
    state.turnDeadlineAt = null;
    state.lastActionSummary = `${player.firstName} finished all 4 tokens and won the match!`;

    await saveMatchState(state);
    await appendGameEvent(matchId, userId, 'token_moved', {
      tokenIndex,
      from: oldProgress,
      to: newProgress,
      captured,
      reachedHome,
      matchWon: true,
    });

    await settleCompletedMatch({
      matchId,
      winnerUserId: player.userId,
      finalizedBy: 'engine',
      notes: 'Completed via classic Ludo victory condition (4 tokens home).',
    });

    return {
      ok: true as const,
      state,
      captured,
      reachedHome,
      bonusTurn: false,
      winnerUserId: player.userId,
    };
  }

  const bonusTurn = dice === 6 || captured.length > 0 || reachedHome;
  const deadline = new Date(Date.now() + settings.turnTimeoutSeconds * 1000).toISOString();

  if (bonusTurn) {
    state.phase = 'waiting_roll';
    state.validTokenIndices = [];
    state.turnDeadlineAt = deadline;
    if (captured.length > 0) {
      state.lastActionSummary = `${player.firstName} captured an opponent token and earned a bonus roll!`;
    } else if (reachedHome) {
      state.lastActionSummary = `${player.firstName} brought a token home and earned a bonus roll!`;
    } else {
      state.lastActionSummary = `${player.firstName} rolled 6 and gets another turn!`;
    }
  } else {
    const nextIdx = advanceTurnIndex(state.players, state.currentTurnIndex);
    const nextPlayer = state.players[nextIdx];
    state.currentTurnIndex = nextIdx;
    state.currentTurnUserId = nextPlayer.userId;
    state.phase = 'waiting_roll';
    state.consecutiveSixes = 0;
    state.validTokenIndices = [];
    state.turnNumber += 1;
    state.turnDeadlineAt = deadline;
    state.lastActionSummary = `${player.firstName} moved token #${tokenIndex + 1}. ${nextPlayer.firstName}'s turn.`;
  }

  await saveMatchState(state);
  await appendGameEvent(matchId, userId, 'token_moved', {
    tokenIndex,
    from: oldProgress,
    to: newProgress,
    captured,
    reachedHome,
    bonusTurn,
    nextTurnUserId: state.currentTurnUserId,
  });

  return {
    ok: true as const,
    state,
    captured,
    reachedHome,
    bonusTurn,
    winnerUserId: null,
  };
}

export async function handlePlayerForfeitOrTimeout(
  matchId: number,
  targetUserId: number,
  reason: 'timeout_limit' | 'disconnect_grace' | 'player_resigned'
): Promise<{ settled: boolean; winnerUserId: number | null; state: LudoGameState } | null> {
  const settings = await getGameSettings();
  const state = await loadMatchState(matchId);
  if (!state || state.phase === 'completed') return null;

  const targetIdx = state.players.findIndex((p) => p.userId === targetUserId);
  if (targetIdx === -1) return null;
  const target = state.players[targetIdx];
  if (target.forfeited) return null;

  target.forfeited = true;

  const db = getDb();
  await db
    .update(matchPlayers)
    .set({ finishedRank: state.players.filter((p) => !p.forfeited).length + 1 })
    .where(eq(matchPlayers.userId, targetUserId));

  const remaining = state.players.filter((p) => !p.forfeited);

  await appendGameEvent(matchId, targetUserId, 'player_forfeited', { reason });

  if (remaining.length === 1) {
    const winner = remaining[0];
    state.phase = 'completed';
    state.winnerUserId = winner.userId;
    state.validTokenIndices = [];
    state.turnDeadlineAt = null;
    state.lastActionSummary = `${target.firstName} forfeited (${reason.replace('_', ' ')}). ${winner.firstName} wins!`;

    await saveMatchState(state);
    await settleCompletedMatch({
      matchId,
      winnerUserId: winner.userId,
      finalizedBy: 'engine',
      notes: `Opponent forfeited (${reason}).`,
    });

    return { settled: true, winnerUserId: winner.userId, state };
  }

  if (state.currentTurnUserId === targetUserId && remaining.length > 1) {
    const nextIdx = advanceTurnIndex(state.players, targetIdx);
    const nextPlayer = state.players[nextIdx];
    state.currentTurnIndex = nextIdx;
    state.currentTurnUserId = nextPlayer.userId;
    state.phase = 'waiting_roll';
    state.consecutiveSixes = 0;
    state.validTokenIndices = [];
    state.turnNumber += 1;
    state.turnDeadlineAt = new Date(Date.now() + settings.turnTimeoutSeconds * 1000).toISOString();
    state.lastActionSummary = `${target.firstName} forfeited. ${nextPlayer.firstName}'s turn.`;
    await saveMatchState(state);
  } else {
    await saveMatchState(state);
  }

  return { settled: false, winnerUserId: null, state };
}

export async function processExpiredTurn(matchId: number) {
  const settings = await getGameSettings();
  const state = await loadMatchState(matchId);
  if (!state || state.phase === 'completed' || !state.turnDeadlineAt) return null;
  if (Date.now() < new Date(state.turnDeadlineAt).getTime()) return null;

  const currentPlayer = state.players[state.currentTurnIndex];
  currentPlayer.consecutiveTimeouts += 1;

  const db = getDb();
  await db
    .update(matchPlayers)
    .set({ consecutiveTimeouts: currentPlayer.consecutiveTimeouts })
    .where(eq(matchPlayers.userId, currentPlayer.userId));

  if (currentPlayer.consecutiveTimeouts >= 3) {
    return handlePlayerForfeitOrTimeout(matchId, currentPlayer.userId, 'timeout_limit');
  }

  // If waiting_move, auto-move first valid token so game keeps flowing; if waiting_roll, pass turn
  if (state.phase === 'waiting_move' && state.validTokenIndices.length > 0) {
    const autoToken = state.validTokenIndices[0];
    const moveRes = await moveTokenForPlayer(matchId, currentPlayer.userId, autoToken);
    if (moveRes.ok) {
      return {
        settled: Boolean(moveRes.winnerUserId),
        winnerUserId: moveRes.winnerUserId,
        state: moveRes.state,
      };
    }
  }

  const nextIdx = advanceTurnIndex(state.players, state.currentTurnIndex);
  const nextPlayer = state.players[nextIdx];
  state.currentTurnIndex = nextIdx;
  state.currentTurnUserId = nextPlayer.userId;
  state.phase = 'waiting_roll';
  state.consecutiveSixes = 0;
  state.validTokenIndices = [];
  state.turnNumber += 1;
  state.turnDeadlineAt = new Date(Date.now() + settings.turnTimeoutSeconds * 1000).toISOString();
  state.lastActionSummary = `${currentPlayer.firstName} timed out (${currentPlayer.consecutiveTimeouts}/3). ${nextPlayer.firstName}'s turn.`;

  await saveMatchState(state);
  await appendGameEvent(matchId, currentPlayer.userId, 'turn_timeout', {
    consecutiveTimeouts: currentPlayer.consecutiveTimeouts,
    nextTurnUserId: nextPlayer.userId,
  });

  return { settled: false, winnerUserId: null, state };
}

export async function getMatchEvents(matchId: number) {
  const db = getDb();
  return db
    .select()
    .from(gameEvents)
    .where(eq(gameEvents.matchId, matchId))
    .orderBy(asc(gameEvents.seq));
}
