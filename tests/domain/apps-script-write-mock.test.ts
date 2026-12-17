import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../apps-script/Code.gs', import.meta.url), 'utf8');
const headers = [
  'تاريخ الإغلاق', 'رقم التذكرة', 'كود الطلبية', 'المتجر', 'التصنيف', 'موضوع التذكرة',
  'موظف الدعم اللي قفلها', 'التقييم (نجوم)', 'تقييمات سيئة للمتجر خلال 30 يوم', 'الاتصال قبل',
  'تاريخ ووقت الاتصال', 'حالة الاتصال', 'سبب عدم الرضا', 'الجهة المسؤولة', 'المشكلة قائمة؟',
  'الإجراء المتخذ', 'الرضا بعد الاتصال', 'وضع التاجر', 'ملاحظات التاجر (بكلامه)', 'الحالة', 'الموظف اللي اتصل',
];

type MockCell = { value: unknown; formula: string; display: string };

function makeHarness(options: { formulaColumn?: number } = {}) {
  const values: unknown[][] = [headers.slice(), Array(21).fill('')];
  const formulas: string[][] = [Array(21).fill(''), Array(21).fill('')];
  const displays: string[][] = [headers.slice(), Array(21).fill('')];
  values[1]![1] = 'T-TEST';
  displays[1]![1] = 'T-TEST';
  values[1]![2] = 'baseline code';
  displays[1]![2] = 'baseline code';
  if (options.formulaColumn) {
    const index = options.formulaColumn - 1;
    values[1]![index] = 42;
    displays[1]![index] = '42';
    formulas[1]![index] = '=SUM(1,41)';
  }
  const writes: string[] = [];
  const sheet = {
    getLastRow: () => 2,
    getRange(row: number, column: number, rowCount = 1, columnCount = 1) {
      return {
        getDisplayValues: () => Array.from({ length: rowCount }, (_, rowOffset) =>
          Array.from({ length: columnCount }, (_, columnOffset) => displays[row - 1 + rowOffset]?.[column - 1 + columnOffset] ?? '')),
        getDisplayValue: () => String(displays[row - 1]?.[column - 1] ?? ''),
        getValue: () => values[row - 1]?.[column - 1] ?? '',
        getFormula: () => formulas[row - 1]?.[column - 1] ?? '',
        setValue(value: unknown) {
          writes.push(String.fromCharCode(64 + column));
          values[row - 1]![column - 1] = value;
          displays[row - 1]![column - 1] = value instanceof Date ? value.toISOString() : String(value);
        },
        clearContent() {
          writes.push(String.fromCharCode(64 + column));
          values[row - 1]![column - 1] = '';
          displays[row - 1]![column - 1] = '';
        },
      };
    },
  };
  const context: Record<string, unknown> = {
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet }) },
  };
  runInNewContext(source, context);
  return { context, values, formulas, displays, writes };
}

test('isolated Apps Script mock mutates only requested A cell and never touches protected B', () => {
  const { context, values, displays, writes } = makeHarness();
  const request = {
    requestId: '57e7494a-4c6d-4df1-b3a7-e08e8622d54f',
    ticketNumber: 'T-TEST',
    expectedDisplayValues: { A: '' },
    desiredValues: { A: '2026-12-17T00:00:00.000Z' },
  };
  const result = (context.applyWriteRequest_ as (input: typeof request) => { ok: boolean; changedColumns?: string[] })(request);
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.changedColumns || []), ['A']);
  assert.deepEqual(writes, ['A']);
  assert.equal(displays[1]![1], 'T-TEST');
  assert.equal(values[1]![1], 'T-TEST');
  assert.equal((values[1]![0] as Date).toISOString(), '2026-12-17T00:00:00.000Z');
});

test('isolated Apps Script mock refuses a formula cell before making any mutation', () => {
  const { context, values, writes } = makeHarness({ formulaColumn: 3 });
  const request = {
    requestId: '57e7494a-4c6d-4df1-b3a7-e08e8622d54f',
    ticketNumber: 'T-TEST',
    expectedDisplayValues: { C: '42' },
    desiredValues: { C: 'replacement' },
  };
  const result = (context.applyWriteRequest_ as (input: typeof request) => { ok: boolean; error?: { code: string } })(request);
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'formula_cell');
  assert.deepEqual(writes, []);
  assert.equal(values[1]![2], 42);
  assert.equal(values[1]![1], 'T-TEST');
});

test('Apps Script request parser rejects column B and validates date and numeric value types', () => {
  const { context } = makeHarness();
  const parseRequest = context.parseWriteRequest_ as (body: string) => unknown;
  const base = {
    requestId: '57e7494a-4c6d-4df1-b3a7-e08e8622d54f',
    ticketNumber: 'T-TEST',
    expectedDisplayValues: { B: 'T-TEST' },
    desiredValues: { B: 'OTHER' },
  };
  assert.equal(parseRequest(JSON.stringify(base)), null);
  const allowedBase = { ...base, expectedDisplayValues: { H: '4' }, desiredValues: { H: 5 } };
  assert.notEqual(parseRequest(JSON.stringify(allowedBase)), null);
  const badNumber = { ...allowedBase, desiredValues: { H: '5' } };
  assert.equal(parseRequest(JSON.stringify(badNumber)), null);
  const badDate = { ...base, expectedDisplayValues: { J: '' }, desiredValues: { J: '2026-12-17' } };
  assert.equal(parseRequest(JSON.stringify(badDate)), null);
});
