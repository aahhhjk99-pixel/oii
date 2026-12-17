import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignedReadUrl,
  buildSignedWriteRequest,
  isAppsScriptBridgeConfigured,
  makeBridgeBodyHash,
  makeBridgeSignature,
  readAppsScriptReviewPayload,
  writeAppsScriptCells,
  type AppsScriptWriteRequest,
  type BridgeConfig,
} from '../../server/apps-script-bridge.ts';

const secret = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$';
const config: BridgeConfig = {
  endpointUrl: 'https://script.google.com/macros/s/AKfycbxexample123/exec',
  secret,
};
const nonce = '1'.repeat(32);
const request: AppsScriptWriteRequest = {
  requestId: '57e7494a-4c6d-4df1-b3a7-e08e8622d54f',
  ticketNumber: 'T-1',
  expectedDisplayValues: { L: 'لم يرد - محاولة 1', S: 'ملاحظة قديمة' },
  desiredValues: { L: 'تم الرد', S: 'تم التواصل مع التاجر' },
};

 test('signed GET contains expiring HMAC metadata and never the raw secret', () => {
  const url = buildSignedReadUrl(config, { timestamp: 1_797_534_316_000, nonce });
  assert.equal(url.searchParams.get('action'), 'reviews');
  assert.equal(url.searchParams.get('ts'), '1797534316000');
  assert.equal(url.searchParams.get('nonce'), nonce);
  assert.equal(url.searchParams.get('sig'), makeBridgeSignature(secret, 'GET', 'reviews', '1797534316000', nonce));
  assert.equal(url.href.includes(secret), false);
});

test('signed POST HMAC includes the SHA-256 hash of the exact UTF-8 body', () => {
  const signed = buildSignedWriteRequest(config, request, { timestamp: 1_797_534_316_000, nonce });
  const bodyHash = makeBridgeBodyHash(signed.bodyText);
  assert.equal(signed.url.searchParams.get('action'), 'write');
  assert.equal(signed.url.searchParams.get('ts'), '1797534316000');
  assert.equal(signed.url.searchParams.get('nonce'), nonce);
  assert.equal(signed.url.searchParams.get('sig'), makeBridgeSignature(secret, 'POST', 'write', '1797534316000', nonce, bodyHash));
  assert.equal(signed.url.href.includes(secret), false);
  assert.equal(signed.bodyText.includes(request.ticketNumber), true);
});

test('bridge config rejects non-Apps-Script URLs and weak or malformed secrets', () => {
  assert.equal(isAppsScriptBridgeConfigured(config), true);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: config.endpointUrl, secret: '0123456789abcdef'.repeat(4) }), true);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: 'http://script.google.com/macros/s/id/exec', secret }), false);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: 'https://example.com/macros/s/id/exec', secret }), false);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: config.endpointUrl, secret: 'short' }), false);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: config.endpointUrl, secret: '0123456789a'.repeat(6) }), false);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: config.endpointUrl, secret: 'z'.repeat(64) }), false);
  assert.equal(isAppsScriptBridgeConfigured({ endpointUrl: config.endpointUrl, secret: 'a'.repeat(64) }), false);
});

test('read follows only the expected Googleusercontent redirect and validates the payload', async () => {
  const calls: URL[] = [];
  const payload = {
    ok: true,
    spreadsheetId: '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ',
    tabName: 'التقييمات السيئة',
    values: [Array(21).fill('')],
    displayValues: [Array(21).fill('')],
    formulaFlags: [Array(21).fill(false)],
    rowsSeen: 0,
    writeEnabled: false,
  };
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    if (calls.length === 1) {
      return new Response(null, { status: 302, headers: { location: 'https://script.googleusercontent.com/macros/echo?key=opaque' } });
    }
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const response = await readAppsScriptReviewPayload(config, fetcher, { now: 1_797_534_316_000, nonce });
  assert.equal(response.rowsSeen, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.hostname, 'script.google.com');
  assert.equal(calls[1]?.hostname, 'script.googleusercontent.com');
});

test('read accepts the boolean Apps Script write-gate state as enabled or disabled', async () => {
  for (const writeEnabled of [false, true]) {
    const payload = {
      ok: true,
      spreadsheetId: '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ',
      tabName: 'التقييمات السيئة',
      values: [Array(21).fill('')],
      displayValues: [Array(21).fill('')],
      formulaFlags: [Array(21).fill(false)],
      rowsSeen: 0,
      writeEnabled,
    };
    const fetcher: typeof fetch = async () => new Response(JSON.stringify(payload), { status: 200 });
    const response = await readAppsScriptReviewPayload(config, fetcher, { now: 1_797_534_316_000, nonce });
    assert.equal(response.writeEnabled, writeEnabled);
  }
});

test('read rejects redirects to arbitrary hosts and mismatched spreadsheet payloads', async () => {
  const redirectFetcher: typeof fetch = async () => new Response(null, {
    status: 302,
    headers: { location: 'https://example.com/redirect' },
  });
  await assert.rejects(
    readAppsScriptReviewPayload(config, redirectFetcher, { now: 1_797_534_316_000, nonce }),
    /sheets_bridge_unavailable/,
  );

  const wrongSheetFetcher: typeof fetch = async () => new Response(JSON.stringify({
    ok: true,
    spreadsheetId: 'other-spreadsheet',
    tabName: 'التقييمات السيئة',
    values: [Array(21).fill('')],
    displayValues: [Array(21).fill('')],
    formulaFlags: [Array(21).fill(false)],
    rowsSeen: 0,
    writeEnabled: false,
  }), { status: 200 });
  await assert.rejects(
    readAppsScriptReviewPayload(config, wrongSheetFetcher, { now: 1_797_534_316_000, nonce }),
    /sheets_payload_invalid/,
  );
});

test('write submits one signed POST and validates the operation result', async () => {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init: init || {} });
    return new Response(JSON.stringify({
      ok: true,
      requestId: request.requestId,
      ticketNumber: request.ticketNumber,
      result: 'applied',
      changedColumns: ['L', 'S'],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const result = await writeAppsScriptCells(config, request, fetcher, { now: 1_797_534_316_000, nonce });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.init.method, 'POST');
  assert.equal(calls[0]?.url.searchParams.get('action'), 'write');
  const bodyText = String(calls[0]?.init.body);
  assert.equal(calls[0]?.url.searchParams.get('sig'), makeBridgeSignature(
    secret, 'POST', 'write', '1797534316000', nonce, makeBridgeBodyHash(bodyText),
  ));
});

test('write follows a safe response redirect with GET and never replays POST', async () => {
  const calls: Array<{ method: string; host: string }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ method: String(init?.method), host: url.hostname });
    if (calls.length === 1) {
      return new Response(null, { status: 302, headers: { location: 'https://script.googleusercontent.com/macros/echo?key=opaque' } });
    }
    return new Response(JSON.stringify({
      ok: true,
      requestId: request.requestId,
      ticketNumber: request.ticketNumber,
      result: 'already_applied',
      changedColumns: [],
    }), { status: 200 });
  };
  const result = await writeAppsScriptCells(config, request, fetcher, { now: 1_797_534_316_000, nonce });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [
    { method: 'POST', host: 'script.google.com' },
    { method: 'GET', host: 'script.googleusercontent.com' },
  ]);
});

test('write allows safe individual cells across A:U but rejects B, invalid dates, formulas, and invalid numeric types', () => {
  assert.doesNotThrow(() => buildSignedWriteRequest(config, {
    ...request, expectedDisplayValues: { A: 'قديم', H: '4', J: 'قديم' },
    desiredValues: { A: '2026-12-17T00:00:00.000Z', H: 5, J: null },
  }));
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, expectedDisplayValues: { B: '' }, desiredValues: { B: 'changed' },
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, expectedDisplayValues: { L: '' }, desiredValues: { M: 'غير مسموح' },
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, requestId: 'not-a-uuid',
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, desiredValues: { K: 'not-a-date' }, expectedDisplayValues: { K: '' },
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, desiredValues: { J: '2026-12-17' }, expectedDisplayValues: { J: '' },
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, desiredValues: { A: '2026-02-30T00:00:00.000Z' }, expectedDisplayValues: { A: '' },
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, desiredValues: { C: '=1+1' }, expectedDisplayValues: { C: '' },
  }), /sheets_payload_invalid/);
  assert.throws(() => buildSignedWriteRequest(config, {
    ...request, desiredValues: { H: '5' }, expectedDisplayValues: { H: '' },
  }), /sheets_payload_invalid/);
});

test('write accepts a 3000-character baseline and rejects longer cell content', () => {
  const longBaseline = { ...request, expectedDisplayValues: { S: 'x'.repeat(3000) }, desiredValues: { S: 'ملاحظة جديدة' } };
  assert.doesNotThrow(() => buildSignedWriteRequest(config, longBaseline));
  assert.throws(() => buildSignedWriteRequest(config, {
    ...longBaseline, expectedDisplayValues: { S: 'x'.repeat(3001) },
  }), /sheets_payload_invalid/);
});

test('write accepts a formula_cell rejection from Apps Script as a protected-cell response', async () => {
  const formulaRequest: AppsScriptWriteRequest = {
    ...request, expectedDisplayValues: { C: '' }, desiredValues: { C: 'new value' },
  };
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    ok: false,
    requestId: formulaRequest.requestId,
    ticketNumber: formulaRequest.ticketNumber,
    error: { code: 'formula_cell' },
  }), { status: 200 });
  const result = await writeAppsScriptCells(config, formulaRequest, fetcher, { now: 1_797_534_316_000, nonce });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'formula_cell');
});
