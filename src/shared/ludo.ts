export type LudoColor = 'red' | 'green' | 'yellow' | 'blue';

export interface Coord {
  row: number;
  col: number;
}

export interface PlayerTokensState {
  userId: number;
  username: string | null;
  firstName: string;
  photoUrl: string | null;
  seatIndex: number;
  color: LudoColor;
  tokens: [number, number, number, number]; // -1 = yard, 0..50 = outer track progress, 51..55 = home col, 56 = finished
  isConnected: boolean;
  consecutiveTimeouts: number;
  forfeited: boolean;
}

export type GamePhase = 'waiting_roll' | 'waiting_move' | 'completed';

export interface LudoGameState {
  matchId: number;
  matchCode: string;
  mode: 'quick' | 'private';
  maxPlayers: 2 | 4;
  entryFeeCents: number;
  prizePoolCents: number;
  commissionCents: number;
  phase: GamePhase;
  turnNumber: number;
  currentTurnIndex: number;
  currentTurnUserId: number;
  lastDice: number | null;
  consecutiveSixes: number;
  validTokenIndices: number[];
  winnerUserId: number | null;
  turnDeadlineAt: string | null;
  players: PlayerTokensState[];
  lastActionSummary: string | null;
}

export const OUTER_TRACK_COORDS: Coord[] = [
  { row: 6, col: 1 }, // 0: Red Start (Safe)
  { row: 6, col: 2 },
  { row: 6, col: 3 },
  { row: 6, col: 4 },
  { row: 6, col: 5 },
  { row: 5, col: 6 },
  { row: 4, col: 6 },
  { row: 3, col: 6 },
  { row: 2, col: 6 }, // 8: Star (Safe)
  { row: 1, col: 6 },
  { row: 0, col: 6 },
  { row: 0, col: 7 },
  { row: 0, col: 8 },
  { row: 1, col: 8 }, // 13: Green Start (Safe)
  { row: 2, col: 8 },
  { row: 3, col: 8 },
  { row: 4, col: 8 },
  { row: 5, col: 8 },
  { row: 6, col: 9 },
  { row: 6, col: 10 },
  { row: 6, col: 11 },
  { row: 6, col: 12 }, // 21: Star (Safe)
  { row: 6, col: 13 },
  { row: 6, col: 14 },
  { row: 7, col: 14 },
  { row: 8, col: 14 },
  { row: 8, col: 13 }, // 26: Yellow Start (Safe)
  { row: 8, col: 12 },
  { row: 8, col: 11 },
  { row: 8, col: 10 },
  { row: 8, col: 9 },
  { row: 9, col: 8 },
  { row: 10, col: 8 },
  { row: 11, col: 8 },
  { row: 12, col: 8 }, // 34: Star (Safe)
  { row: 13, col: 8 },
  { row: 14, col: 8 },
  { row: 14, col: 7 },
  { row: 14, col: 6 },
  { row: 13, col: 6 }, // 39: Blue Start (Safe)
  { row: 12, col: 6 },
  { row: 11, col: 6 },
  { row: 10, col: 6 },
  { row: 9, col: 6 },
  { row: 8, col: 5 },
  { row: 8, col: 4 },
  { row: 8, col: 3 },
  { row: 8, col: 2 }, // 47: Star (Safe)
  { row: 8, col: 1 },
  { row: 8, col: 0 },
  { row: 7, col: 0 },
  { row: 6, col: 0 }, // 51
];

export const START_TRACK_OFFSET: Record<LudoColor, number> = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

export const SAFE_TRACK_INDICES = new Set<number>([0, 8, 13, 21, 26, 34, 39, 47]);

export const HOME_COLUMN_COORDS: Record<LudoColor, Coord[]> = {
  red: [
    { row: 7, col: 1 },
    { row: 7, col: 2 },
    { row: 7, col: 3 },
    { row: 7, col: 4 },
    { row: 7, col: 5 },
  ],
  green: [
    { row: 1, col: 7 },
    { row: 2, col: 7 },
    { row: 3, col: 7 },
    { row: 4, col: 7 },
    { row: 5, col: 7 },
  ],
  yellow: [
    { row: 7, col: 13 },
    { row: 7, col: 12 },
    { row: 7, col: 11 },
    { row: 7, col: 10 },
    { row: 7, col: 9 },
  ],
  blue: [
    { row: 13, col: 7 },
    { row: 12, col: 7 },
    { row: 11, col: 7 },
    { row: 10, col: 7 },
    { row: 9, col: 7 },
  ],
};

export const YARD_SLOT_COORDS: Record<LudoColor, Coord[]> = {
  red: [
    { row: 1.5, col: 1.5 },
    { row: 1.5, col: 3.5 },
    { row: 3.5, col: 1.5 },
    { row: 3.5, col: 3.5 },
  ],
  green: [
    { row: 1.5, col: 10.5 },
    { row: 1.5, col: 12.5 },
    { row: 3.5, col: 10.5 },
    { row: 3.5, col: 12.5 },
  ],
  yellow: [
    { row: 10.5, col: 10.5 },
    { row: 10.5, col: 12.5 },
    { row: 12.5, col: 10.5 },
    { row: 12.5, col: 12.5 },
  ],
  blue: [
    { row: 10.5, col: 1.5 },
    { row: 10.5, col: 3.5 },
    { row: 12.5, col: 1.5 },
    { row: 12.5, col: 3.5 },
  ],
};

export const HOME_GOAL_COORDS: Record<LudoColor, Coord> = {
  red: { row: 7, col: 6.2 },
  green: { row: 6.2, col: 7 },
  yellow: { row: 7, col: 7.8 },
  blue: { row: 7.8, col: 7 },
};

export function getGlobalTrackIndex(color: LudoColor, progress: number): number | null {
  if (progress < 0 || progress > 50) return null;
  return (START_TRACK_OFFSET[color] + progress) % 52;
}

export function getTokenBoardCoord(
  color: LudoColor,
  tokenIndex: number,
  progress: number
): Coord {
  if (progress < 0) {
    return YARD_SLOT_COORDS[color][tokenIndex] ?? YARD_SLOT_COORDS[color][0];
  }
  if (progress <= 50) {
    const globalIdx = getGlobalTrackIndex(color, progress)!;
    return OUTER_TRACK_COORDS[globalIdx];
  }
  if (progress <= 55) {
    return HOME_COLUMN_COORDS[color][progress - 51];
  }
  return HOME_GOAL_COORDS[color];
}

export function getValidTokenIndices(
  tokens: [number, number, number, number],
  dice: number
): number[] {
  const valid: number[] = [];
  for (let i = 0; i < 4; i++) {
    const pos = tokens[i];
    if (pos === 56) continue;
    if (pos === -1) {
      if (dice === 6) valid.push(i);
    } else if (pos + dice <= 56) {
      valid.push(i);
    }
  }
  return valid;
}

export function getSeatColors(maxPlayers: 2 | 4): LudoColor[] {
  return maxPlayers === 2 ? ['red', 'yellow'] : ['red', 'green', 'yellow', 'blue'];
}

export function formatEtb(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
