import test from 'node:test';
import assert from 'node:assert/strict';
import { EXPECTED_REVIEW_HEADERS, parseReviewSheetPayload, ReviewSheetError } from '../../server/review-reader.ts';
import { NAWRAS_REVIEW_TAB, NAWRAS_SPREADSHEET_ID, type AppsScriptReadPayload } from '../../server/apps-script-bridge.ts';

const row = (values: unknown[] = [], display: string[] = []) => ({
  values: Array.from({ length: 21 }, (_, index) => values[index] ?? ''),
  display: Array.from({ length: 21 }, (_, index) => display[index] ?? String(values[index] ?? '')),
});

function payload(rows: Array<{ values: unknown[]; display: string[] }>): AppsScriptReadPayload {
  return {
    ok: true,
    spreadsheetId: NAWRAS_SPREADSHEET_ID,
    tabName: NAWRAS_REVIEW_TAB,
    values: [Array.from(EXPECTED_REVIEW_HEADERS), ...rows.map((item) => item.values)],
    displayValues: [Array.from(EXPECTED_REVIEW_HEADERS), ...rows.map((item) => item.display)],
    formulaFlags: [Array(21).fill(false), ...rows.map(() => Array(21).fill(false))],
    rowsSeen: rows.length,
    writeEnabled: false,
  };
}

test('maps columns A:U into review fields and preserves displayed identifiers beside raw edit values', () => {
  const record = row(
    ['2026-12-16T10:00:00.000Z', 7, 23, 'متجر النورس', 'توصيل', 'تأخر الطلب', 'موظف دعم', 1, 2, '2026-12-18T10:00:00.000Z', '', '', '', '', '', '', '', '', '', '', ''],
    ['16/12/2026', '0007', '0023', 'متجر النورس', 'توصيل', 'تأخر الطلب', 'موظف دعم', '1', '2', '18/12/2026', '', '', '', '', '', '', '', '', '', '', ''],
  );
  const result = parseReviewSheetPayload(payload([record]), '2026-12-16T12:00:00.000Z');
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.ticketNumber, '0007');
  assert.equal(result.records[0]?.orderCode, '0023');
  assert.equal(result.records[0]?.store, 'متجر النورس');
  assert.equal(result.records[0]?.stars, 1);
  assert.equal(result.records[0]?.badReviews30Days, 2);
  assert.equal(result.records[0]?.closedAt, '2026-12-16T10:00:00.000Z');
  assert.equal(result.records[0]?.firstSeenAt, null);
  assert.equal(result.records[0]?.arrivalTimeKnown, false);
  assert.deepEqual(result.followupDisplayValuesByTicket.get('0007'), {
    K: '', L: '', M: '', N: '', O: '', P: '', Q: '', R: '', S: '', T: '', U: '',
  });
  assert.deepEqual(result.cellDisplayValuesByTicket.get('0007'), {
    A: '16/12/2026', C: '0023', D: 'متجر النورس', E: 'توصيل', F: 'تأخر الطلب', G: 'موظف دعم', H: '1', I: '2', J: '18/12/2026',
    K: '', L: '', M: '', N: '', O: '', P: '', Q: '', R: '', S: '', T: '', U: '',
  });
  assert.deepEqual(result.cellEditValuesByTicket.get('0007'), {
    A: '2026-12-16T10:00:00.000Z', C: 23, D: 'متجر النورس', E: 'توصيل', F: 'تأخر الطلب', G: 'موظف دعم',
    H: 1, I: 2, J: '2026-12-18T10:00:00.000Z', K: '', L: '', M: '', N: '', O: '', P: '', Q: '', R: '', S: '', T: '', U: '',
  });
});

test('excludes every duplicated ticket and rows missing the ticket number', () => {
  const repeated = row(['', 'T-1'], ['', 'T-1']);
  const repeated2 = row(['', 'T-1'], ['', 'T-1']);
  const missing = row(['', '', '', 'متجر بلا رقم'], ['', '', '', 'متجر بلا رقم']);
  const safe = row(['', 'T-2'], ['', 'T-2']);
  const result = parseReviewSheetPayload(payload([repeated, repeated2, missing, safe]), '2026-12-16T12:00:00.000Z');
  assert.deepEqual(result.duplicateTickets, ['T-1']);
  assert.equal(result.missingTicketCount, 1);
  assert.deepEqual(result.records.map((item) => item.ticketNumber), ['T-2']);
  assert.equal(result.rowsSeen, 4);
  assert.equal(result.rowsAccepted, 1);
  assert.equal(result.rowsRejected, 3);
  assert.equal(result.followupDisplayValuesByTicket.has('T-1'), false);
  assert.equal(result.followupDisplayValuesByTicket.has('T-2'), true);
});

test('fails closed if an expected header changes', () => {
  const base = payload([]);
  const badHeaders = { ...base, displayValues: [['تاريخ مختلف', ...base.displayValues[0]!.slice(1)]] };
  assert.throws(() => parseReviewSheetPayload(badHeaders), (error) => error instanceof ReviewSheetError && error.code === 'sheet_layout_mismatch');
});

test('reads the source whether the independent Apps Script write gate is enabled or disabled', () => {
  const base = payload([]);
  for (const writeEnabled of [false, true]) {
    const result = parseReviewSheetPayload({ ...base, writeEnabled });
    assert.equal(result.rowsSeen, 0);
    assert.equal(result.appsScriptWriteEnabled, writeEnabled);
  }
});

test('formula flags identify protected columns without carrying formula expressions', () => {
  const record = row(['', 'T-3', 'ORDER-3'], ['', 'T-3', 'ORDER-3']);
  const source = payload([record]);
  source.formulaFlags[1]![2] = true;
  const result = parseReviewSheetPayload(source);
  assert.deepEqual(result.formulaColumnsByTicket.get('T-3'), ['C']);
  assert.equal(result.cellEditValuesByTicket.get('T-3')?.C, 'ORDER-3');
});

test('reads only rows closed on/after 2026-12-01 and reports how many older rows were skipped', () => {
  const old = row(['2026-11-19T10:00:00.000Z', 1001], ['19/11/2026', '1001']);
  const edge = row(['2026-12-01T00:00:00.000Z', 1002], ['01/12/2026', '1002']);
  const recent = row(['2026-12-16T10:00:00.000Z', 1003], ['16/12/2026', '1003']);
  const result = parseReviewSheetPayload(payload([old, edge, recent]), '2026-12-17T12:00:00.000Z');
  assert.deepEqual(result.records.map((item) => item.ticketNumber), ['1002', '1003']);
  assert.equal(result.rowsBeforeWindow, 1);
  assert.equal(result.windowStart, '2026-12-01');
  assert.equal(result.cellDisplayValuesByTicket.has('1001'), false);
});

test('reads an optional merchant phone column added after U by header name, without touching A:U', () => {
  const base = payload([row(
    ['2026-12-16T10:00:00.000Z', 7, 23, 'متجر', 'توصيل', 'طلب', 'موظف', 1, 2, '2026-12-18T10:00:00.000Z'],
    ['16/12/2026', '0007', '0023', 'متجر', 'توصيل', 'طلب', 'موظف', '1', '2', '18/12/2026'],
  )]);
  const withPhone = {
    ...base,
    values: base.values.map((line, index) => [...line, index === 0 ? 'هاتف المتجر' : index === 1 ? '0910000000' : '']),
    displayValues: base.displayValues.map((line, index) => [...line, index === 0 ? 'هاتف المتجر' : index === 1 ? '0910000000' : '']),
    formulaFlags: base.formulaFlags.map((line) => [...line, false]),
  };
  const result = parseReviewSheetPayload(withPhone, '2026-12-16T12:00:00.000Z');
  assert.equal(result.records.length, 1);
  assert.equal(result.storePhoneByTicket.get('0007'), '0910000000');
  assert.equal(parseReviewSheetPayload(base, '2026-12-16T12:00:00.000Z').storePhoneByTicket.size, 0);
});
