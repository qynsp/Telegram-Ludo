export interface PlayerProfile {
  id: number;
  telegramId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  photoUrl: string | null;
  status: string;
  gamesPlayed: number;
  gamesWon: number;
  gamesLost: number;
  createdAt: string;
}

export interface WalletData {
  id: number;
  userId: number;
  availableCents: number;
  reservedCents: number;
  totalDepositedCents: number;
  totalWithdrawnCents: number;
}

export interface WalletTransaction {
  id: number;
  reference: string;
  type: string;
  amountCents: number;
  balanceType: string;
  direction: string;
  availableAfterCents: number;
  reservedAfterCents: number;
  status: string;
  description: string;
  createdAt: string;
}

export interface DepositRecord {
  id: number;
  reference: string;
  method: string;
  amountCents: number;
  transactionRef: string | null;
  voucherCode: string | null;
  senderPhone: string | null;
  screenshotData?: string | null;
  status: string;
  adminNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
  username?: string | null;
  firstName?: string;
  telegramId?: string;
}

export interface WithdrawalRecord {
  id: number;
  reference: string;
  method: string;
  amountCents: number;
  accountNumber: string;
  accountName: string;
  status: string;
  payoutReference: string | null;
  adminNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
  username?: string | null;
  firstName?: string;
  telegramId?: string;
}

export interface PaymentSettingsPublic {
  telebirrNumber: string;
  telebirrName: string;
  cbeBirrNumber: string;
  cbeBirrName: string;
  voucherEnabled: boolean;
  depositsEnabled: boolean;
  withdrawalsEnabled: boolean;
  realMoneyEnabled: boolean;
  minDepositCents: number;
  maxDepositCents: number;
  minWithdrawalCents: number;
  maxWithdrawalCents: number;
  paymentInstructions: string;
}

export interface GameSettingsData {
  entryTiersJson: number[];
  twoPlayerEnabled: boolean;
  fourPlayerEnabled: boolean;
  commissionPercent: number;
  winnerPayoutMode: string;
  minEntryCents: number;
  maxEntryCents: number;
  turnTimeoutSeconds: number;
  reconnectGraceSeconds: number;
  matchmakingTimeoutSeconds: number;
  maxConcurrentPlayers: number;
}

export interface RoomMemberView {
  userId: number;
  seatIndex: number;
  isReady: boolean;
  username: string | null;
  firstName: string;
  photoUrl: string | null;
  color: 'red' | 'green' | 'yellow' | 'blue';
  isOwner: boolean;
}

export interface PrivateRoomView {
  id: number;
  roomCode: string;
  ownerUserId: number;
  maxPlayers: 2 | 4;
  entryFeeCents: number;
  status: string;
  members: RoomMemberView[];
}

export interface MatchSummary {
  id?: number;
  matchId?: number;
  matchCode: string;
  mode: string;
  maxPlayers: number;
  entryFeeCents: number;
  prizePoolCents: number;
  commissionCents?: number;
  status: string;
  winnerUserId: number | null;
  createdAt: string;
  endedAt?: string | null;
  color?: string;
  finishedRank?: number | null;
}
