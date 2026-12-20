import type { NextFunction, Request, Response } from 'express';
import { computePermissions, PERMISSION_KEYS } from '../src/domain/permissions.ts';
import type { SystemRole } from '../src/domain/types.ts';
import type { AuthenticatedRequest } from './auth.ts';
import { getAdminClient } from './db.ts';

/**
 * Effective access is resolved server-side from: role defaults, active permission groups,
 * per-user overrides and globally disabled features. Any change bumps the version so every
 * request (and every cached login) re-evaluates immediately.
 */
let accessVersion = 1;
let contextCache: { version: number; loadedAt: number; groupPerms: Map<string, string[]>; overrides: Map<string, { permission: string; granted: boolean }[]>; disabled: Set<string> } | null = null;
const CONTEXT_TTL_MS = 20_000;
const userCache = new Map<string, { version: number; expiresAt: number; permissions: Set<string> }>();

export function bumpAccessVersion() {
  accessVersion += 1;
  contextCache = null;
  userCache.clear();
}
export function currentAccessVersion() {
  return accessVersion;
}

async function loadContext() {
  if (contextCache && contextCache.version === accessVersion && Date.now() - contextCache.loadedAt < CONTEXT_TTL_MS) return contextCache;
  const admin = getAdminClient();
  const [groupsResult, linksResult, overridesResult, flagsResult] = await Promise.all([
    admin.from('permission_groups').select('group_id,permissions,is_active').limit(500),
    admin.from('user_permission_groups').select('user_id,group_id').limit(5000),
    admin.from('user_permission_overrides').select('user_id,permission,granted').limit(5000),
    admin.from('feature_flags').select('feature_key,is_enabled').limit(500),
  ]);
  const failure = groupsResult.error || linksResult.error || overridesResult.error || flagsResult.error;
  if (failure) throw new Error('access_context_unavailable');
  const activeGroups = new Map<string, string[]>();
  for (const row of groupsResult.data || []) if (row.is_active) activeGroups.set(row.group_id, (row.permissions || []) as string[]);
  const groupPerms = new Map<string, string[]>();
  for (const link of linksResult.data || []) {
    const perms = activeGroups.get(link.group_id);
    if (!perms) continue;
    groupPerms.set(link.user_id, [...(groupPerms.get(link.user_id) || []), ...perms]);
  }
  const overrides = new Map<string, { permission: string; granted: boolean }[]>();
  for (const row of overridesResult.data || []) {
    overrides.set(row.user_id, [...(overrides.get(row.user_id) || []), { permission: row.permission, granted: row.granted }]);
  }
  const disabled = new Set<string>();
  for (const row of flagsResult.data || []) if (!row.is_enabled) disabled.add(row.feature_key);
  contextCache = { version: accessVersion, loadedAt: Date.now(), groupPerms, overrides, disabled };
  return contextCache;
}

export async function permissionsForUser(userId: string, role: SystemRole): Promise<Set<string>> {
  const cached = userCache.get(userId);
  if (cached && cached.version === accessVersion && cached.expiresAt > Date.now()) return cached.permissions;
  const context = await loadContext();
  const permissions = computePermissions({
    role,
    groupPermissions: context.groupPerms.get(userId) || [],
    overrides: context.overrides.get(userId) || [],
    disabledFeatures: context.disabled,
  });
  if (userCache.size > 5000) userCache.clear();
  userCache.set(userId, { version: accessVersion, expiresAt: Date.now() + CONTEXT_TTL_MS, permissions });
  return permissions;
}

/** Raw assignment data (groups, overrides, disabled features) for the admin screen. */
export async function rawAccessContext() {
  const context = await loadContext();
  return { groupPerms: context.groupPerms, overrides: context.overrides, disabled: context.disabled, version: context.version };
}

export function requirePerm(...allowed: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) return res.status(401).json({ error: { code: 'unauthorized', message: 'سجّل الدخول أولاً.' } });
    void permissionsForUser(auth.userId, auth.profile.role)
      .then((permissions) => {
        if (allowed.some((key) => permissions.has(key))) return next();
        return res.status(403).json({ error: { code: 'forbidden', message: 'هذه الصفحة أو الإجراء غير مفعّل لحسابك حالياً. تواصل مع مدير النظام.' } });
      })
      .catch(() => res.status(503).json({ error: { code: 'access_unavailable', message: 'تعذر التحقق من الصلاحيات حالياً.' } }));
  };
}

export function assertKnownPermissions(keys: string[]): string[] {
  return [...new Set(keys)].filter((key) => PERMISSION_KEYS.has(key));
}
