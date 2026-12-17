import type { NextFunction, Request, Response } from 'express';
import type { SystemRole } from '../src/domain/types';
import { getAdminClient, getAuthClient, ServiceConfigurationError } from './db';

export interface AuthProfile {
  userId: string;
  fullName: string;
  email: string;
  role: SystemRole;
  isActive: boolean;
  mustChangePassword: boolean;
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

  try {
    const { data, error } = await getAuthClient().auth.getUser(match[1]);
    if (error || !data.user) return res.status(401).json({ error: { code: 'invalid_session', message: 'انتهت الجلسة. سجّل الدخول من جديد.' } });
    const { data: row, error: profileError } = await getAdminClient()
      .from('app_users')
      .select('user_id,full_name,email,role,is_active,must_change_password')
      .eq('user_id', data.user.id)
      .maybeSingle();
    if (profileError) return res.status(503).json({ error: { code: 'profile_unavailable', message: 'تعذر التحقق من صلاحية الحساب.' } });
    if (!row || !knownRoles.has(row.role)) return res.status(403).json({ error: { code: 'account_not_provisioned', message: 'لم يُسند لهذا الحساب دور في المنظومة.' } });
    if (!row.is_active) return res.status(403).json({ error: { code: 'account_disabled', message: 'هذا الحساب معطل. تواصل مع مدير النظام.' } });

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
