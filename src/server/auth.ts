import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import { users, wallets, adminUsers } from '../db/schema.ts';

const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_JWT_SECRET;
}

export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}

export interface PlayerJwtPayload {
  sub: number;
  telegramId: string;
  tokenType: 'player';
}

export interface AdminJwtPayload {
  sub: number;
  username: string;
  adminRole: string;
  tokenType: 'admin';
}

export interface AuthenticatedPlayerRequest extends Request {
  player?: {
    id: number;
    telegramId: string;
    username: string | null;
    firstName: string;
    lastName: string | null;
    photoUrl: string | null;
    status: string;
  };
}

export interface AuthenticatedAdminRequest extends Request {
  admin?: {
    id: number;
    username: string;
    role: string;
    status: string;
  };
}

export function isPreviewAuthAllowed(): boolean {
  const hasBotToken = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
  if (!hasBotToken) return true;
  return process.env.ALLOW_PREVIEW_AUTH === 'true';
}

export function verifyTelegramInitData(
  initData: string,
  botToken: string
): { valid: true; user: TelegramWebAppUser; authDate: number } | { valid: false; error: string } {
  if (!initData || typeof initData !== 'string') {
    return { valid: false, error: 'Missing Telegram initData.' };
  }
  if (!botToken) {
    return { valid: false, error: 'TELEGRAM_BOT_TOKEN is not configured on the server.' };
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) {
    return { valid: false, error: 'Missing initData signature hash.' };
  }

  const authDateStr = params.get('auth_date');
  const authDate = authDateStr ? Number(authDateStr) : 0;
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { valid: false, error: 'Invalid auth_date in initData.' };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (nowSeconds - authDate > 86400) {
    return { valid: false, error: 'Telegram session expired. Please reopen the Mini App.' };
  }

  const pairs: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      pairs.push(`${key}=${value}`);
    }
  });
  pairs.sort((a, b) => a.localeCompare(b));
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHashHex = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const providedBuf = Buffer.from(hash, 'hex');
  const computedBuf = Buffer.from(computedHashHex, 'hex');
  if (providedBuf.length !== computedBuf.length || !crypto.timingSafeEqual(providedBuf, computedBuf)) {
    return { valid: false, error: 'Telegram initData signature verification failed.' };
  }

  const rawUser = params.get('user');
  if (!rawUser) {
    return { valid: false, error: 'Missing user payload in Telegram initData.' };
  }

  try {
    const parsed = JSON.parse(rawUser) as TelegramWebAppUser;
    if (!parsed || typeof parsed.id !== 'number' || !parsed.first_name) {
      return { valid: false, error: 'Malformed Telegram user object.' };
    }
    return { valid: true, user: parsed, authDate };
  } catch {
    return { valid: false, error: 'Unable to parse Telegram user JSON.' };
  }
}

export function signPlayerJwt(userId: number, telegramId: string): string {
  const payload: PlayerJwtPayload = {
    sub: userId,
    telegramId,
    tokenType: 'player',
  };
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '24h' });
}

export function verifyPlayerJwt(token: string): PlayerJwtPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as unknown as PlayerJwtPayload;
    if (!decoded || decoded.tokenType !== 'player' || typeof decoded.sub !== 'number') {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function signAdminJwt(adminId: number, username: string, adminRole: string): string {
  const payload: AdminJwtPayload = {
    sub: adminId,
    username,
    adminRole,
    tokenType: 'admin',
  };
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '12h' });
}

export function verifyAdminJwt(token: string): AdminJwtPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as unknown as AdminJwtPayload;
    if (!decoded || decoded.tokenType !== 'admin' || typeof decoded.sub !== 'number') {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export async function upsertPlayerFromTelegram(tgUser: TelegramWebAppUser) {
  const db = getDb();
  const telegramId = String(tgUser.id);

  return db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(users)
      .where(eq(users.telegramId, telegramId))
      .limit(1);

    let userRecord = existing[0];
    if (userRecord) {
      const updated = await tx
        .update(users)
        .set({
          username: tgUser.username ?? userRecord.username,
          firstName: tgUser.first_name,
          lastName: tgUser.last_name ?? null,
          photoUrl: tgUser.photo_url ?? userRecord.photoUrl,
          lastActiveAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(users.id, userRecord.id))
        .returning();
      userRecord = updated[0];
    } else {
      const inserted = await tx
        .insert(users)
        .values({
          telegramId,
          username: tgUser.username ?? null,
          firstName: tgUser.first_name,
          lastName: tgUser.last_name ?? null,
          photoUrl: tgUser.photo_url ?? null,
          status: 'active',
        })
        .returning();
      userRecord = inserted[0];

      await tx.insert(wallets).values({
        userId: userRecord.id,
        availableCents: 0,
        reservedCents: 0,
      });
    }

    return userRecord;
  });
}

export async function ensureEnvAdminSeeded(): Promise<void> {
  const initialPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();
  const initialUsername = (process.env.ADMIN_INITIAL_USERNAME?.trim() || 'admin').toLowerCase();
  if (!initialPassword) return;

  const db = getDb();
  const existing = await db
    .select()
    .from(adminUsers)
    .where(eq(adminUsers.username, initialUsername))
    .limit(1);

  if (existing.length === 0) {
    await db.insert(adminUsers).values({
      username: initialUsername,
      passwordHash: hashPassword(initialPassword),
      role: 'super_admin',
      status: 'active',
    });
  }
}

export async function requirePlayerAuth(
  req: AuthenticatedPlayerRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  const payload = verifyPlayerJwt(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired player session.' });
    return;
  }

  try {
    const db = getDb();
    const rows = await db.select().from(users).where(eq(users.id, payload.sub)).limit(1);
    const user = rows[0];
    if (!user) {
      res.status(401).json({ error: 'Account not found.' });
      return;
    }
    if (user.status !== 'active') {
      res.status(403).json({ error: 'Account is suspended. Contact support.' });
      return;
    }

    req.player = {
      id: user.id,
      telegramId: user.telegramId,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      photoUrl: user.photoUrl,
      status: user.status,
    };
    next();
  } catch (err) {
    console.error('Player auth lookup failed:', err);
    res.status(500).json({ error: 'Authentication verification failed.' });
  }
}

export async function requireAdminAuth(
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  const payload = verifyAdminJwt(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired admin session.' });
    return;
  }

  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.id, payload.sub))
      .limit(1);
    const admin = rows[0];
    if (!admin || admin.status !== 'active') {
      res.status(403).json({ error: 'Admin access denied.' });
      return;
    }

    req.admin = {
      id: admin.id,
      username: admin.username,
      role: admin.role,
      status: admin.status,
    };
    next();
  } catch (err) {
    console.error('Admin auth lookup failed:', err);
    res.status(500).json({ error: 'Admin verification failed.' });
  }
}
