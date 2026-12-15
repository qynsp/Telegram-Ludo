import type { Request } from 'express';
import { getDb } from '../db/index.ts';
import { adminAuditLogs } from '../db/schema.ts';

export async function logAdminAction(params: {
  adminId: number;
  action: string;
  targetType: string;
  targetId: string | number;
  details?: Record<string, unknown>;
  req?: Request;
}): Promise<void> {
  const db = getDb();
  const ip =
    (params.req?.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    params.req?.socket?.remoteAddress ||
    null;

  await db.insert(adminAuditLogs).values({
    adminId: params.adminId,
    action: params.action,
    targetType: params.targetType,
    targetId: String(params.targetId),
    detailsJson: params.details ?? {},
    ipAddress: ip,
  });
}
