import {
  pgTable,
  serial,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

export const adminUsers = pgTable('admin_users', {
  id: serial('id').primaryKey(),
  username: text('username').notNull().unique(),
  email: text('email'),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('super_admin'),
  status: text('status').notNull().default('active'),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    telegramId: text('telegram_id').notNull().unique(),
    username: text('username'),
    firstName: text('first_name').notNull(),
    lastName: text('last_name'),
    photoUrl: text('photo_url'),
    status: text('status').notNull().default('active'),
    gamesPlayed: integer('games_played').notNull().default(0),
    gamesWon: integer('games_won').notNull().default(0),
    gamesLost: integer('games_lost').notNull().default(0),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_users_status').on(table.status),
    index('idx_users_games_won').on(table.gamesWon),
  ]
);

export const wallets = pgTable('wallets', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  availableCents: bigint('available_cents', { mode: 'number' }).notNull().default(0),
  reservedCents: bigint('reserved_cents', { mode: 'number' }).notNull().default(0),
  totalDepositedCents: bigint('total_deposited_cents', { mode: 'number' }).notNull().default(0),
  totalWithdrawnCents: bigint('total_withdrawn_cents', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const walletTransactions = pgTable(
  'wallet_transactions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    walletId: integer('wallet_id')
      .notNull()
      .references(() => wallets.id),
    reference: text('reference').notNull().unique(),
    type: text('type').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    balanceType: text('balance_type').notNull(),
    direction: text('direction').notNull(),
    availableAfterCents: bigint('available_after_cents', { mode: 'number' }).notNull(),
    reservedAfterCents: bigint('reserved_after_cents', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('completed'),
    relatedType: text('related_type'),
    relatedId: text('related_id'),
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_wallet_tx_user_created').on(table.userId, table.createdAt),
    index('idx_wallet_tx_type').on(table.type),
  ]
);

export const deposits = pgTable(
  'deposits',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    reference: text('reference').notNull().unique(),
    method: text('method').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    transactionRef: text('transaction_ref'),
    voucherCode: text('voucher_code'),
    senderPhone: text('sender_phone'),
    screenshotData: text('screenshot_data'),
    status: text('status').notNull().default('pending'),
    adminId: integer('admin_id').references(() => adminUsers.id),
    adminNote: text('admin_note'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_deposits_status_created').on(table.status, table.createdAt),
    index('idx_deposits_user').on(table.userId),
  ]
);

export const withdrawals = pgTable(
  'withdrawals',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    reference: text('reference').notNull().unique(),
    method: text('method').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    accountNumber: text('account_number').notNull(),
    accountName: text('account_name').notNull(),
    status: text('status').notNull().default('pending'),
    payoutReference: text('payout_reference'),
    adminId: integer('admin_id').references(() => adminUsers.id),
    adminNote: text('admin_note'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_withdrawals_status_created').on(table.status, table.createdAt),
    index('idx_withdrawals_user').on(table.userId),
  ]
);

export const paymentSettings = pgTable('payment_settings', {
  id: integer('id').primaryKey().default(1),
  telebirrNumber: text('telebirr_number').notNull().default('0911000000'),
  telebirrName: text('telebirr_name').notNull().default('EthioLudo Treasury'),
  cbeBirrNumber: text('cbe_birr_number').notNull().default('1000000000000'),
  cbeBirrName: text('cbe_birr_name').notNull().default('EthioLudo Treasury'),
  voucherEnabled: boolean('voucher_enabled').notNull().default(false),
  depositsEnabled: boolean('deposits_enabled').notNull().default(true),
  withdrawalsEnabled: boolean('withdrawals_enabled').notNull().default(true),
  realMoneyEnabled: boolean('real_money_enabled').notNull().default(false),
  minDepositCents: bigint('min_deposit_cents', { mode: 'number' }).notNull().default(5000),
  maxDepositCents: bigint('max_deposit_cents', { mode: 'number' }).notNull().default(1000000),
  minWithdrawalCents: bigint('min_withdrawal_cents', { mode: 'number' }).notNull().default(10000),
  maxWithdrawalCents: bigint('max_withdrawal_cents', { mode: 'number' }).notNull().default(500000),
  paymentInstructions: text('payment_instructions')
    .notNull()
    .default(
      'Transfer the exact amount using Telebirr or CBE Birr, then enter your transaction reference and attach the transfer screenshot for treasury verification.'
    ),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedByAdminId: integer('updated_by_admin_id').references(() => adminUsers.id),
});

export const gameSettings = pgTable('game_settings', {
  id: integer('id').primaryKey().default(1),
  entryTiersJson: jsonb('entry_tiers_json')
    .$type<number[]>()
    .notNull()
    .default([1000, 2500, 5000, 10000, 25000]),
  twoPlayerEnabled: boolean('two_player_enabled').notNull().default(true),
  fourPlayerEnabled: boolean('four_player_enabled').notNull().default(true),
  commissionPercent: integer('commission_percent').notNull().default(10),
  winnerPayoutMode: text('winner_payout_mode').notNull().default('winner_takes_all'),
  minEntryCents: bigint('min_entry_cents', { mode: 'number' }).notNull().default(500),
  maxEntryCents: bigint('max_entry_cents', { mode: 'number' }).notNull().default(50000),
  turnTimeoutSeconds: integer('turn_timeout_seconds').notNull().default(30),
  reconnectGraceSeconds: integer('reconnect_grace_seconds').notNull().default(60),
  matchmakingTimeoutSeconds: integer('matchmaking_timeout_seconds').notNull().default(90),
  maxConcurrentPlayers: integer('max_concurrent_players').notNull().default(500),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedByAdminId: integer('updated_by_admin_id').references(() => adminUsers.id),
});

export const gameRooms = pgTable(
  'game_rooms',
  {
    id: serial('id').primaryKey(),
    roomCode: text('room_code').notNull().unique(),
    ownerUserId: integer('owner_user_id')
      .notNull()
      .references(() => users.id),
    mode: text('mode').notNull().default('private'),
    maxPlayers: integer('max_players').notNull().default(2),
    entryFeeCents: bigint('entry_fee_cents', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('waiting'),
    settingsJson: jsonb('settings_json')
      .$type<{ turnTimeoutSeconds?: number; allowCaptureBonus?: boolean }>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_game_rooms_status').on(table.status)]
);

export const roomMembers = pgTable(
  'room_members',
  {
    id: serial('id').primaryKey(),
    roomId: integer('room_id')
      .notNull()
      .references(() => gameRooms.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    seatIndex: integer('seat_index').notNull(),
    isReady: boolean('is_ready').notNull().default(false),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_room_members_room_user').on(table.roomId, table.userId),
    uniqueIndex('uq_room_members_room_seat').on(table.roomId, table.seatIndex),
  ]
);

export const matchmakingQueue = pgTable(
  'matchmaking_queue',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    maxPlayers: integer('max_players').notNull(),
    entryFeeCents: bigint('entry_fee_cents', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('searching'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_mm_queue_bucket').on(table.status, table.maxPlayers, table.entryFeeCents)]
);

export const matches = pgTable(
  'matches',
  {
    id: serial('id').primaryKey(),
    matchCode: text('match_code').notNull().unique(),
    roomId: integer('room_id').references(() => gameRooms.id),
    mode: text('mode').notNull(),
    maxPlayers: integer('max_players').notNull(),
    entryFeeCents: bigint('entry_fee_cents', { mode: 'number' }).notNull(),
    prizePoolCents: bigint('prize_pool_cents', { mode: 'number' }).notNull(),
    commissionCents: bigint('commission_cents', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('active'),
    currentTurnUserId: integer('current_turn_user_id').references(() => users.id),
    winnerUserId: integer('winner_user_id').references(() => users.id),
    turnDeadlineAt: timestamp('turn_deadline_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_matches_status').on(table.status),
    index('idx_matches_created').on(table.createdAt),
  ]
);

export const matchPlayers = pgTable(
  'match_players',
  {
    id: serial('id').primaryKey(),
    matchId: integer('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    seatIndex: integer('seat_index').notNull(),
    color: text('color').notNull(),
    entryLockedCents: bigint('entry_locked_cents', { mode: 'number' }).notNull().default(0),
    entrySettled: boolean('entry_settled').notNull().default(false),
    isReady: boolean('is_ready').notNull().default(true),
    isConnected: boolean('is_connected').notNull().default(true),
    disconnectedAt: timestamp('disconnected_at', { withTimezone: true }),
    consecutiveTimeouts: integer('consecutive_timeouts').notNull().default(0),
    finishedRank: integer('finished_rank'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_match_players_match_user').on(table.matchId, table.userId),
    uniqueIndex('uq_match_players_match_seat').on(table.matchId, table.seatIndex),
    index('idx_match_players_user').on(table.userId),
  ]
);

export const gameStates = pgTable('game_states', {
  matchId: integer('match_id')
    .primaryKey()
    .references(() => matches.id, { onDelete: 'cascade' }),
  stateJson: jsonb('state_json').$type<Record<string, unknown>>().notNull(),
  turnNumber: integer('turn_number').notNull().default(1),
  phase: text('phase').notNull().default('waiting_roll'),
  lastDice: integer('last_dice'),
  consecutiveSixes: integer('consecutive_sixes').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const gameEvents = pgTable(
  'game_events',
  {
    id: serial('id').primaryKey(),
    matchId: integer('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    userId: integer('user_id').references(() => users.id),
    eventType: text('event_type').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_game_events_match_seq').on(table.matchId, table.seq)]
);

export const matchResults = pgTable('match_results', {
  id: serial('id').primaryKey(),
  matchId: integer('match_id')
    .notNull()
    .unique()
    .references(() => matches.id, { onDelete: 'cascade' }),
  winnerUserId: integer('winner_user_id').references(() => users.id),
  prizePoolCents: bigint('prize_pool_cents', { mode: 'number' }).notNull(),
  commissionCents: bigint('commission_cents', { mode: 'number' }).notNull(),
  payoutCents: bigint('payout_cents', { mode: 'number' }).notNull(),
  settlementStatus: text('settlement_status').notNull().default('paid'),
  finalizedBy: text('finalized_by').notNull().default('engine'),
  finalizedAt: timestamp('finalized_at', { withTimezone: true }).notNull().defaultNow(),
  notes: text('notes'),
});

export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    id: serial('id').primaryKey(),
    adminId: integer('admin_id')
      .notNull()
      .references(() => adminUsers.id),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_audit_logs_created').on(table.createdAt)]
);
