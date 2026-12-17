import { db, schema } from '../db/index.js';
export async function audit(userId: string | null, collegeId: string | null, action: string, entity?: string, entityId?: string, meta?: unknown) {
  await db.insert(schema.auditLogs).values({ userId, collegeId, action, entity, entityId, meta: meta as any });
}
