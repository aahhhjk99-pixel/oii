import type { NextFunction, Request, Response } from 'express';
import type { SystemRole } from '../src/domain/types.ts';
import { createHash } from 'node:crypto';
import { getAdminClient, getAuthClient, getUserSessionClient, ServiceConfigurationError } from './db.ts';
import { currentAccessVersion } from './permissions.ts';

/** Short-lived verification cache: avoids 2 Supabase round-trips on every API call. */
const AUTH_CACHE_MS = 90_000;
const authCache = new Map<string, { auth: NonNullable<AuthenticatedRequest['auth']>; expiresAt: number; accessVersion: number }>();
const authCacheKey = (token: string) => createHash('sha256').update(token).digest('hex');

export function invalidateAuthUser(userId: string) {
  for (const [key, entry] of authCache) if (entry.auth.userId === userId) authCache.delete(key);
}
export function invalidateAllAuth() {
  authCache.clear();
}

export interface AuthProfile {
  userId: string;
  fullName: string;
  email: string;
  role: SystemRole;
  isActive: boolean;
  mustChangePassword: boolean;
  telegramChatId?: string | null;
}

export interface AuthenticatedRequest extends Request {
  auth?: {
    accessToken: string;
    userId: string;
    email: string;
    profile: AuthProfile;
  };
}

const knownRoles = new Set<string>([
  'system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer',
]);

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const request = req as AuthenticatedRequest;
  const authorization = req.header('authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ error: { code: 'unauthorized', message: 'سجّل الدخول أولاً.' } });

  const cacheKey = authCacheKey(match[1]);
  const cached = authCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.accessVersion === currentAccessVersion()) {
    request.auth = cached.auth;
    return next();
  }
  if (cached) authCache.delete(cacheKey);

  try {
    const { data, error } = await getAuthClient().auth.getUser(match[1]);
    if (error || !data.user) return res.status(401).json({ error: { code: 'invalid_session', message: 'انتهت الجلسة. سجّل الدخول من جديد.' } });
    const profileQuery = (client: ReturnType<typeof getAdminClient>) => client
      .from('app_users')
      .select('user_id,full_name,email,role,is_active,must_change_password,telegram_chat_id,deleted_at')
      .eq('user_id', data.user!.id)
      .maybeSingle();
    let { data: row, error: profileError } = await profileQuery(getAdminClient());
    if (profileError) {
      // Privileged key unavailable or rejected: fall back to the user's own session,
      // which can only read this account's profile row.
      ({ data: row, error: profileError } = await profileQuery(getUserSessionClient(match[1])));
    }
    if (profileError) return res.status(503).json({ error: { code: 'profile_unavailable', message: 'تعذر التحقق من صلاحية الحساب.' } });
    if (!row || !knownRoles.has(row.role)) return res.status(403).json({ error: { code: 'account_not_provisioned', message: 'لم يُسند لهذا الحساب دور في المنظومة.' } });
    if (!row || row.deleted_at || !row.is_active) return res.status(403).json({ error: { code: 'account_disabled', message: 'هذا الحساب معطل. تواصل مع مدير النظام.' } });

    request.auth = {
      accessToken: match[1],
      userId: data.user.id,
      email: data.user.email || row.email,
      profile: {
        userId: row.user_id,
        fullName: row.full_name,
        email: row.email,
        role: row.role as SystemRole,
        isActive: row.is_active,
        mustChangePassword: row.must_change_password,
      },
    };
    if (authCache.size > 5000) authCache.clear();
    authCache.set(cacheKey, { auth: request.auth, expiresAt: Date.now() + AUTH_CACHE_MS, accessVersion: currentAccessVersion() });
    return next();
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return res.status(503).json({ error: { code: 'service_not_configured', message: error.message } });
    return res.status(503).json({ error: { code: 'auth_unavailable', message: 'تعذر التحقق من الجلسة حالياً.' } });
  }
}

export function requireRoles(...allowed: SystemRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) return res.status(401).json({ error: { code: 'unauthorized', message: 'سجّل الدخول أولاً.' } });
    if (!allowed.includes(auth.profile.role)) return res.status(403).json({ error: { code: 'forbidden', message: 'ليس لديك صلاحية لهذا الإجراء.' } });
    return next();
  };
}

export function authOf(req: Request) {
  return (req as AuthenticatedRequest).auth!;
}
