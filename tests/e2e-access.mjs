// Isolated end-to-end check for account/permission management. Creates temporary users,
// exercises the API, verifies instant application, then deletes everything it created.
import { createClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';

const URL = 'https://oqveornzaibizvsxhkqb.supabase.co';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BASE = 'http://localhost:3000';
const anonKey = (await (await fetch(`${BASE}/api/public-config`)).json()).publishableKey;
const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });
const pub = createClient(URL, anonKey, { auth: { persistSession: false } });
const stamp = Date.now();
const created = [];
const check = (label, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' :: ' + extra : ''}`); if (!ok) process.exitCode = 1; };

async function makeUser(role) {
  const email = `nawras-test-${role}-${stamp}@example.com`;
  const password = 'T-' + randomBytes(12).toString('hex');
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  created.push(data.user.id);
  const { error: e2 } = await admin.from('app_users').insert({ user_id: data.user.id, full_name: `Test ${role}`, email, role, is_active: true, must_change_password: false });
  if (e2) throw e2;
  const { data: signIn, error: e3 } = await pub.auth.signInWithPassword({ email, password });
  if (e3) throw e3;
  return { id: data.user.id, token: signIn.session.access_token };
}

async function call(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const me = async (t) => (await call('GET', '/api/me', t)).data.permissions || [];

let groupId = '';
try {
  const adm = await makeUser('system_admin');
  const viewer = await makeUser('viewer');
  let p = await me(viewer.token);
  check('viewer default has no calls page', !p.includes('page_calls'));
  check('viewer default has reviews page', p.includes('page_reviews'));
  check('viewer blocked from users API', (await call('GET', '/api/users', viewer.token)).status === 403);
  check('admin can read users API', (await call('GET', '/api/users', adm.token)).status === 200);

  // Edit account: name, email and password of the viewer.
  const newEmail = `nawras-test-edited-${stamp}@example.com`;
  const newPassword = 'P-' + randomBytes(12).toString('hex');
  const edited = await call('PATCH', `/api/users/${viewer.id}`, adm.token, { fullName: 'Test Viewer Edited', email: newEmail, password: newPassword });
  check('admin edits name+email+password', edited.status === 200, JSON.stringify(edited.data).slice(0, 120));
  const { data: row } = await admin.from('app_users').select('full_name,email').eq('user_id', viewer.id).maybeSingle();
  check('name and email persisted', row?.full_name === 'Test Viewer Edited' && row?.email === newEmail);
  const { data: relogin, error: reloginErr } = await pub.auth.signInWithPassword({ email: newEmail, password: newPassword });
  check('login works with new email+password', !reloginErr && Boolean(relogin?.session));
  viewer.token = relogin.session.access_token;

  // Group with several permissions at once.
  const g = await call('POST', '/api/groups', adm.token, { name: `Test group ${stamp}`, description: 'e2e', permissions: ['page_calls', 'act_log_calls', 'page_performance'] });
  check('create group', g.status === 201);
  groupId = g.data.groupId;
  const assign = await call('PUT', `/api/users/${viewer.id}/access`, adm.token, { groupIds: [groupId], overrides: {} });
  check('assign group', assign.status === 200);
  p = await me(viewer.token);
  check('group grants all 3 permissions immediately', ['page_calls', 'act_log_calls', 'page_performance'].every((k) => p.includes(k)));
  check('viewer can now open calls API', (await call('GET', '/api/calls?limit=1', viewer.token)).status === 200);

  const off = await call('PATCH', `/api/groups/${groupId}`, adm.token, { isActive: false });
  check('disable group', off.status === 200);
  p = await me(viewer.token);
  check('disabling group removes permissions immediately', !p.includes('page_calls') && !p.includes('act_log_calls'));
  check('viewer blocked again on calls API', (await call('GET', '/api/calls?limit=1', viewer.token)).status === 403);
  await call('PATCH', `/api/groups/${groupId}`, adm.token, { isActive: true });

  // Individual override revoke.
  await call('PUT', `/api/users/${viewer.id}/access`, adm.token, { groupIds: [groupId], overrides: { page_calls: false } });
  p = await me(viewer.token);
  check('individual revoke overrides group', !p.includes('page_calls') && p.includes('page_performance'));
  await call('PUT', `/api/users/${viewer.id}/access`, adm.token, { groupIds: [], overrides: { act_alerts_send: true } });
  p = await me(viewer.token);
  check('individual grant works', p.includes('act_alerts_send') && !p.includes('page_calls'));

  // Global feature toggle.
  const f = await call('PUT', '/api/features/page_reports', adm.token, { enabled: false });
  check('disable feature', f.status === 200);
  p = await me(viewer.token);
  check('feature disabled removes it from users immediately', !p.includes('page_reports'));
  check('reports API blocked for viewer', (await call('GET', '/api/reports', viewer.token)).status === 403);
  const pa = await me(adm.token);
  check('admin keeps access to re-enable', pa.includes('page_reports'));
  const locked = await call('PUT', '/api/features/page_users', adm.token, { enabled: false });
  check('core page cannot be disabled', locked.status === 409);
  const re = await call('PUT', '/api/features/page_reports', adm.token, { enabled: true });
  check('re-enable feature', re.status === 200 && (await me(viewer.token)).includes('page_reports'));

  // Non-admin cannot manage.
  check('viewer cannot toggle features', (await call('PUT', '/api/features/page_calls', viewer.token, { enabled: false })).status === 403);
  check('viewer cannot edit accounts', (await call('PATCH', `/api/users/${adm.id}`, viewer.token, { fullName: 'x' })).status === 403);

  // Delete and restore an account.
  const victim = await makeUser('review_agent');
  check('target visible in list before delete', (await call('GET', '/api/users', adm.token)).data.items.some((u) => u.userId === victim.id));
  const del = await call('DELETE', `/api/users/${victim.id}`, adm.token);
  check('admin deletes account', del.status === 200, JSON.stringify(del.data).slice(0, 100));
  check('deleted account cannot use API', [401, 403].includes((await call('GET', '/api/me', victim.token)).status));
  check('deleted account hidden from list', !(await call('GET', '/api/users', adm.token)).data.items.some((u) => u.userId === victim.id));
  const withDeleted = (await call('GET', '/api/users?includeDeleted=1', adm.token)).data.items.find((u) => u.userId === victim.id);
  check('deleted account shown with flag', Boolean(withDeleted?.deletedAt));
  check('deleted account cannot be edited', (await call('PATCH', `/api/users/${victim.id}`, adm.token, { fullName: 'x' })).status === 409);
  check('cannot delete self', (await call('DELETE', `/api/users/${adm.id}`, adm.token)).status === 409);
  const restEmail = `nawras-test-restored-${stamp}@example.com`;
  const restored = await call('POST', `/api/users/${victim.id}/restore`, adm.token, { email: restEmail, password: 'R-' + randomBytes(12).toString('hex') });
  check('admin restores account', restored.status === 200, JSON.stringify(restored.data).slice(0, 100));
  const { data: rl } = await pub.auth.signInWithPassword({ email: restEmail, password: (await admin.auth.admin.listUsers({ perPage: 1 })).data ? undefined : undefined }).catch(() => ({ data: null }));
  void rl;
  const { data: restoredRow } = await admin.from('app_users').select('deleted_at,is_active,email').eq('user_id', victim.id).maybeSingle();
  check('restored account active with new email', !restoredRow.deleted_at && restoredRow.is_active && restoredRow.email === restEmail);
  const { data: delAudit } = await admin.from('audit_events').select('event_type').eq('subject_user_id', victim.id).eq('event_type', 'user_deleted').limit(1);
  check('delete is audited', (delAudit || []).length === 1);
  created.push(victim.id);

  // Deactivate user.
  const dis = await call('PATCH', `/api/users/${viewer.id}`, adm.token, { isActive: false });
  check('deactivate account', dis.status === 200);
  check('deactivated account blocked', (await call('GET', '/api/me', viewer.token)).status === 403);
  const { data: audits } = await admin.from('audit_events').select('event_type').in('subject_user_id', created).limit(50);
  const types = new Set((audits || []).map((a) => a.event_type));
  check('audit records user edits', types.has('user_email_changed') && types.has('user_password_reset') && types.has('user_permissions_changed'), [...types].join(','));
} catch (error) {
  console.log('ERROR', error?.message || error);
  process.exitCode = 1;
} finally {
  if (groupId) await admin.from('permission_groups').delete().eq('group_id', groupId);
  for (const id of created) {
    await admin.from('audit_events').delete().or(`actor_user_id.eq.${id},subject_user_id.eq.${id}`);
    await admin.from('notifications').delete().eq('recipient_user_id', id);
    await admin.from('login_events').delete().eq('user_id', id);
    await admin.from('user_notification_prefs').delete().eq('user_id', id);
    const { error: delErr } = await admin.from('app_users').delete().eq('user_id', id);
    if (delErr) console.log('cleanup app_users failed', delErr.code);
    await admin.auth.admin.deleteUser(id);
  }
  const { data: left } = await admin.from('app_users').select('user_id').in('user_id', created.length ? created : ['00000000-0000-0000-0000-000000000000']).limit(10);
  const { count } = await admin.from('feature_flags').select('feature_key', { count: 'exact', head: true }).eq('is_enabled', false);
  console.log('cleanup done; leftover test users:', (left || []).length, '; disabled features:', count ?? 0);
}
