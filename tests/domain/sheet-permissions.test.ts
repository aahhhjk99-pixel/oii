import test from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveWritableColumns,
  GENERAL_CELL_COLUMNS,
  validateGeneralCellChanges,
  WRITABLE_SHEET_COLUMNS,
} from '../../src/domain/sheet-permissions.ts';

test('system admin receives every safe column except cells containing formulas', () => {
  const columns = effectiveWritableColumns('system_admin', [], ['C', 'U']);
  assert.deepEqual(columns, WRITABLE_SHEET_COLUMNS.filter((column) => column !== 'C' && column !== 'U'));
  assert.equal(columns.includes('B' as never), false);
});

test('non-admin users receive only explicitly granted columns, less formula cells', () => {
  assert.deepEqual(effectiveWritableColumns('review_agent', ['A', 'C', 'L', 'U'], ['C']), ['A', 'L', 'U']);
  assert.deepEqual(effectiveWritableColumns('viewer', WRITABLE_SHEET_COLUMNS), WRITABLE_SHEET_COLUMNS);
});

test('general cell editor accepts only A and C:J, never B or follow-up K:U', () => {
  assert.deepEqual(GENERAL_CELL_COLUMNS, ['A', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
  assert.deepEqual(validateGeneralCellChanges({ A: '2026-12-17T00:00:00.000Z', C: 'ORD-1', J: null }), [
    { column: 'A', value: '2026-12-17T00:00:00.000Z' },
    { column: 'C', value: 'ORD-1' },
    { column: 'J', value: null },
  ]);
  assert.throws(() => validateGeneralCellChanges({ B: 'ticket-key' }), /A وC:J/);
  assert.throws(() => validateGeneralCellChanges({ K: 'follow-up' }), /A وC:J/);
  assert.throws(() => validateGeneralCellChanges({ A: '=SUM(1,2)' }), /لا تقبل صيغة/);
  assert.throws(() => validateGeneralCellChanges({ J: 'ليس تاريخاً' }), /تاريخاً صالحاً/);
  assert.throws(() => validateGeneralCellChanges({ J: '2026-02-30T00:00:00.000Z' }), /تاريخاً صالحاً/);
  assert.throws(() => validateGeneralCellChanges({ A: 'x'.repeat(3001) }), /تتجاوز الحد/);
  assert.deepEqual(validateGeneralCellChanges({ H: '5', I: '0' }), [
    { column: 'H', value: 5 }, { column: 'I', value: 0 },
  ]);
  assert.throws(() => validateGeneralCellChanges({ H: '6' }), /من 1 إلى 5/);
  assert.throws(() => validateGeneralCellChanges({ I: '-1' }), /غير سالب/);
  assert.throws(() => validateGeneralCellChanges({ C: 23 }), /لا يقبل قيمة رقمية/);
});
