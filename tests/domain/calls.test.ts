import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  connectionStatusFor, isCallExhausted, isKnownConnectionStatus, MAX_CALL_ATTEMPTS, requiresCallback,
} from '../../src/domain/calls';

test('no answer maps to attempt-specific status and closes after the third attempt', () => {
  assert.equal(connectionStatusFor('no_answer', 1), 'لم يرد - محاولة 1');
  assert.equal(connectionStatusFor('no_answer', 2), 'لم يرد - محاولة 2');
  assert.equal(connectionStatusFor('no_answer', 3), 'لم يرد - 3 محاولات');
  for (const attempt of [1, 2, 3]) assert.ok(isKnownConnectionStatus(connectionStatusFor('no_answer', attempt)));
});

test('answered, invalid number and callback map to original list values', () => {
  assert.equal(connectionStatusFor('answered', 1), 'تم الرد');
  assert.equal(connectionStatusFor('invalid_number', 2), 'رقم غير صحيح');
  assert.equal(connectionStatusFor('callback_requested', 1), 'طلب الاتصال لاحقاً');
  for (const outcome of ['answered', 'invalid_number', 'callback_requested'] as const) {
    assert.ok(isKnownConnectionStatus(connectionStatusFor(outcome, 1)));
  }
});

test('exhaustion requires three attempts without an answered call', () => {
  assert.equal(MAX_CALL_ATTEMPTS, 3);
  assert.equal(isCallExhausted([{ outcome: 'no_answer' }, { outcome: 'no_answer' }]), false);
  assert.equal(isCallExhausted([{ outcome: 'no_answer' }, { outcome: 'no_answer' }, { outcome: 'no_answer' }]), true);
  assert.equal(isCallExhausted([{ outcome: 'no_answer' }, { outcome: 'answered' }, { outcome: 'no_answer' }]), false);
});

test('callback is required only for unanswered outcomes', () => {
  assert.equal(requiresCallback('no_answer'), true);
  assert.equal(requiresCallback('callback_requested'), true);
  assert.equal(requiresCallback('answered'), false);
  assert.equal(requiresCallback('invalid_number'), false);
});
