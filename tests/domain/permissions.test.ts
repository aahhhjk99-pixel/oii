import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computePermissions, defaultPermissionsFor, PERMISSION_KEYS } from '../../src/domain/permissions';

test('admin holds every permission', () => {
  const perms = computePermissions({ role: 'system_admin', groupPermissions: [], overrides: [], disabledFeatures: ['page_reports'] });
  assert.equal(perms.size, PERMISSION_KEYS.size);
});

test('viewer defaults exclude calls page and management', () => {
  const perms = computePermissions({ role: 'viewer', groupPermissions: [], overrides: [], disabledFeatures: [] });
  assert.ok(!perms.has('page_calls'));
  assert.ok(!perms.has('act_manage_users'));
  assert.ok(perms.has('page_reviews'));
});

test('groups add permissions together and inactive/unknown keys are ignored', () => {
  const perms = computePermissions({ role: 'viewer', groupPermissions: ['page_calls', 'act_log_calls', 'unknown_key'], overrides: [], disabledFeatures: [] });
  assert.ok(perms.has('page_calls'));
  assert.ok(perms.has('act_log_calls'));
  assert.ok(!perms.has('unknown_key'));
});

test('individual overrides grant and revoke, and disabled features win', () => {
  const perms = computePermissions({
    role: 'review_agent',
    groupPermissions: ['page_reports'],
    overrides: [{ permission: 'page_reports', granted: false }, { permission: 'act_alerts_send', granted: true }],
    disabledFeatures: ['widget_whatsapp'],
  });
  assert.ok(!perms.has('page_reports'));
  assert.ok(perms.has('act_alerts_send'));
  assert.ok(!perms.has('widget_whatsapp'));
});

test('every role default only uses known keys', () => {
  for (const key of ['company_manager', 'quality_manager', 'review_agent', 'viewer'] as const) {
    for (const perm of defaultPermissionsFor(key)) assert.ok(PERMISSION_KEYS.has(perm));
  }
});
