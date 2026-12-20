const SPREADSHEET_ID = '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ';
const REVIEW_TAB_NAME = 'التقييمات السيئة';
const REVIEW_COLUMN_COUNT = 21; // A:U only
const MAX_READ_COLUMNS = 60; // extra read-only columns after U (matched by header name)
const SCRIPT_SECRET_PROPERTY = 'NAWRAS_BRIDGE_HMAC_SECRET';
const WRITE_ENABLED_PROPERTY = 'NAWRAS_SHEETS_WRITE_ENABLED';
const CLOCK_SKEW_MS = 120000;
const NONCE_TTL_SECONDS = 300;
const MAX_WRITE_BODY_BYTES = 32768;
const MAX_EXPECTED_TEXT_LENGTH = 3000;
const MAX_DESIRED_TEXT_LENGTH = 3000;
const MAX_TICKET_NUMBER_LENGTH = 128;
// Only rows whose closed date (column A) is on/after this day are returned for reading.
const READ_WINDOW_START_TEXT = '2026-12-01';
const READ_WINDOW_START_UTC_MS = Date.UTC(2026, 11, 1);
const WRITE_COLUMNS = ['A', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U'];
const EXPECTED_REVIEW_HEADERS = [
  'تاريخ الإغلاق',
  'رقم التذكرة',
  'كود الطلبية',
  'المتجر',
  'التصنيف',
  'موضوع التذكرة',
  'موظف الدعم اللي قفلها',
  'التقييم (نجوم)',
  'تقييمات سيئة للمتجر خلال 30 يوم',
  'الاتصال قبل',
  'تاريخ ووقت الاتصال',
  'حالة الاتصال',
  'سبب عدم الرضا',
  'الجهة المسؤولة',
  'المشكلة قائمة؟',
  'الإجراء المتخذ',
  'الرضا بعد الاتصال',
  'وضع التاجر',
  'ملاحظات التاجر (بكلامه)',
  'الحالة',
  'الموظف اللي اتصل',
];

function doGet(e) {
  try {
    if (!isAuthorized_(e, 'GET', 'reviews', null)) {
      return json_({ ok: false, error: { code: 'unauthorized' } });
    }

    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sheet = spreadsheet.getSheetByName(REVIEW_TAB_NAME);
    if (!sheet) return json_({ ok: false, error: { code: 'source_not_found' } });

    const lastRow = Math.max(sheet.getLastRow(), 1);
    // Read A:U plus any extra columns the owner adds (e.g. merchant phone); writes stay limited to A:U.
    const readColumns = Math.min(Math.max(sheet.getLastColumn(), REVIEW_COLUMN_COUNT), MAX_READ_COLUMNS);
    const header = sheet.getRange(1, 1, 1, readColumns);
    const headerFormulas = header.getFormulas();
    const firstDataRow = findWindowStartRow_(sheet, lastRow);
    const dataCount = Math.max(lastRow - firstDataRow + 1, 0);
    const range = dataCount > 0 ? sheet.getRange(firstDataRow, 1, dataCount, readColumns) : null;
    const formulas = range ? range.getFormulas() : [];
    return json_({
      ok: true,
      spreadsheetId: SPREADSHEET_ID,
      tabName: REVIEW_TAB_NAME,
      windowStart: READ_WINDOW_START_TEXT,
      values: header.getValues().concat(range ? range.getValues() : []),
      displayValues: header.getDisplayValues().concat(range ? range.getDisplayValues() : []),
      // Expose formula presence only; formula text is never returned to the server.
      formulaFlags: headerFormulas.map(function (row) { return row.map(function (formula) { return formula !== ''; }); })
        .concat(formulas.map(function (row) { return row.map(function (formula) { return formula !== ''; }); })),
      rowsSeen: dataCount,
      writeEnabled: isWriteEnabled_(),
    });
  } catch (_) {
    // Never return source data, stack traces, or internal identifiers in errors.
    return json_({ ok: false, error: { code: 'read_failed' } });
  }
}

// Rows are ordered by closed date; scan column A once to find the first row in the window.
// Returns lastRow + 1 when no row qualifies (header only).
function findWindowStartRow_(sheet, lastRow) {
  if (lastRow < 2) return lastRow + 1;
  const columnA = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let index = 0; index < columnA.length; index += 1) {
    const value = columnA[index][0];
    if (value instanceof Date && value.getTime() >= READ_WINDOW_START_UTC_MS) return index + 2;
  }
  return lastRow + 1;
}

function doPost(e) {
  const body = e && e.postData && typeof e.postData.contents === 'string'
    ? e.postData.contents
    : '';
  if (utf8ByteLength_(body) > MAX_WRITE_BODY_BYTES) {
    return json_(writeError_('invalid_write_request'));
  }

  try {
    if (!isAuthorized_(e, 'POST', 'write', body)) {
      return json_(writeError_('write_failed'));
    }
    if (!isWriteEnabled_()) return json_(writeError_('writes_disabled'));

    const request = parseWriteRequest_(body);
    if (!request) return json_(writeError_('invalid_write_request'));

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      return json_(writeError_('write_failed', request));
    }
    try {
      return json_(applyWriteRequest_(request));
    } finally {
      lock.releaseLock();
    }
  } catch (_) {
    // Do not expose exception messages, stack traces, sheet contents, or secrets.
    return json_(writeError_('write_failed'));
  }
}

function isWriteEnabled_() {
  try {
    return PropertiesService.getScriptProperties().getProperty(WRITE_ENABLED_PROPERTY) === 'true';
  } catch (_) {
    return false;
  }
}

function isValidBridgeSecret_(secret) {
  const hexSecret = /^[a-fA-F0-9]{64,}$/.test(secret)
    && new Set(secret.toLowerCase()).size >= 12;
  const textSecret = /^[\x21-\x7E]{64,}$/.test(secret)
    && new Set(secret).size >= 20
    && [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(function (pattern) { return pattern.test(secret); }).length >= 3;
  return hexSecret || textSecret;
}

function isAuthorized_(e, method, expectedAction, body) {
  const params = e && e.parameter ? e.parameter : {};
  const timestampText = String(params.ts || '');
  const nonce = String(params.nonce || '').toLowerCase();
  const signature = String(params.sig || '').toLowerCase();
  if (String(params.action || '') !== expectedAction) return false;
  if (!/^\d{13}$/.test(timestampText)) return false;
  if (!/^[a-f0-9]{32}$/.test(nonce)) return false;
  if (!/^[a-f0-9]{64}$/.test(signature)) return false;

  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > CLOCK_SKEW_MS) return false;

  const secret = PropertiesService.getScriptProperties().getProperty(SCRIPT_SECRET_PROPERTY) || '';
  if (!isValidBridgeSecret_(secret)) return false;

  const canonicalParts = ['v1', method, expectedAction, timestampText, nonce];
  if (method === 'POST' && expectedAction === 'write') {
    canonicalParts.push(bytesToHex_(Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      body,
      Utilities.Charset.UTF_8,
    )).toLowerCase());
  }
  const canonical = canonicalParts.join('\n');
  const expectedSignature = bytesToHex_(Utilities.computeHmacSha256Signature(canonical, secret));
  if (!constantTimeEquals_(expectedSignature, signature)) return false;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return false;
  try {
    const cache = CacheService.getScriptCache();
    const cacheKey = 'nawras_nonce_' + nonce;
    if (cache.get(cacheKey)) return false;
    cache.put(cacheKey, '1', NONCE_TTL_SECONDS);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function parseWriteRequest_(body) {
  let request;
  try {
    request = JSON.parse(body);
  } catch (_) {
    return null;
  }
  if (!isPlainObject_(request)
    || !hasExactKeys_(request, ['requestId', 'ticketNumber', 'expectedDisplayValues', 'desiredValues'])
    || typeof request.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.requestId)
    || typeof request.ticketNumber !== 'string'
    || request.ticketNumber.length < 1
    || request.ticketNumber.length > MAX_TICKET_NUMBER_LENGTH
    || request.ticketNumber.trim() !== request.ticketNumber
    || /[\u0000-\u001f\u007f]/.test(request.ticketNumber)
    || !isPlainObject_(request.expectedDisplayValues)
    || !isPlainObject_(request.desiredValues)) {
    return null;
  }

  const expectedKeys = Object.keys(request.expectedDisplayValues).sort();
  const desiredKeys = Object.keys(request.desiredValues).sort();
  if (expectedKeys.length === 0 || expectedKeys.length > WRITE_COLUMNS.length
    || expectedKeys.length !== desiredKeys.length) return null;

  for (let index = 0; index < expectedKeys.length; index += 1) {
    const column = expectedKeys[index];
    if (column !== desiredKeys[index] || WRITE_COLUMNS.indexOf(column) === -1) return null;
    const expectedValue = request.expectedDisplayValues[column];
    if (typeof expectedValue !== 'string' || expectedValue.length > MAX_EXPECTED_TEXT_LENGTH) return null;
    if (!isAllowedDesiredValue_(column, request.desiredValues[column])) return null;
  }
  return request;
}

function isAllowedDesiredValue_(column, value) {
  if (value === null) return true;
  if (column === 'K') {
    if (value === '') return true;
    return typeof value === 'string' && isValidIsoUtcDateTime_(value);
  }
  if (column === 'H') return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
  if (column === 'I') return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000000000;
  if (column === 'A' || column === 'J') return typeof value === 'string' && isValidIsoUtcDateTime_(value);
  if (typeof value !== 'string') return false;
  return value.length <= MAX_DESIRED_TEXT_LENGTH && !/^\s*=/.test(value);
}

function isValidIsoUtcDateTime_(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return false;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  const roundTrip = new Date(timestamp).toISOString();
  const milliseconds = match[3] ? (match[3] + '00').slice(0, 3) : '000';
  return roundTrip.slice(0, 19) === match[1] + 'T' + match[2]
    && roundTrip.slice(20, 23) === milliseconds;
}

function applyWriteRequest_(request) {
  try {
    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sheet = spreadsheet.getSheetByName(REVIEW_TAB_NAME);
    if (!sheet) return writeError_('write_failed', request);

    const headerValues = sheet.getRange(1, 1, 1, REVIEW_COLUMN_COUNT).getDisplayValues()[0];
    if (!headersMatch_(headerValues)) return writeError_('write_failed', request);

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return writeError_('ticket_not_found', request);
    const ticketDisplays = sheet.getRange(2, 2, lastRow - 1, 1).getDisplayValues();
    const matches = [];
    for (let index = 0; index < ticketDisplays.length; index += 1) {
      if (ticketDisplays[index][0] === request.ticketNumber) matches.push(index + 2);
    }
    if (matches.length === 0) return writeError_('ticket_not_found', request);
    if (matches.length !== 1) return writeError_('duplicate_ticket_number', request);

    const rowNumber = matches[0];
    const pendingWrites = [];

    for (const column of Object.keys(request.desiredValues).sort()) {
      const columnNumber = column.charCodeAt(0) - 64;
      const cell = sheet.getRange(rowNumber, columnNumber, 1, 1);
      if (cell.getFormula()) return writeError_('formula_cell', request);
      const desiredValue = normalizedDesiredValue_(column, request.desiredValues[column]);
      const currentValue = cell.getValue();
      if (valuesMatch_(currentValue, desiredValue)) continue; // A prior attempt already applied it.
      if (cell.getDisplayValue() !== request.expectedDisplayValues[column]) {
        return writeError_('write_conflict', request);
      }
      pendingWrites.push({ column: column, columnNumber: columnNumber, value: desiredValue });
    }

    if (pendingWrites.length === 0) {
      return writeSuccess_(request, 'already_applied', []);
    }

    let writeThrew = false;
    const changedColumns = [];
    for (const update of pendingWrites) {
      try {
        const cell = sheet.getRange(rowNumber, update.columnNumber, 1, 1);
        // Recheck the live cell immediately before mutation; formulas are never written or cleared.
        if (cell.getFormula()) return writeError_('formula_cell', request, changedColumns);
        if (valuesMatch_(cell.getValue(), update.value)) continue;
        if (cell.getDisplayValue() !== request.expectedDisplayValues[update.column]) {
          return writeError_('write_conflict', request, changedColumns);
        }
        if (update.value === null) cell.clearContent();
        else cell.setValue(update.value);
        changedColumns.push(update.column);
      } catch (_) {
        writeThrew = true;
        break;
      }
    }

    let everyRequestedValueMatches = true;
    for (const column of Object.keys(request.desiredValues).sort()) {
      const columnNumber = column.charCodeAt(0) - 64;
      const cell = sheet.getRange(rowNumber, columnNumber, 1, 1);
      if (cell.getFormula()) return writeError_('formula_cell', request, changedColumns);
      const desiredValue = normalizedDesiredValue_(column, request.desiredValues[column]);
      if (!valuesMatch_(cell.getValue(), desiredValue)) {
        everyRequestedValueMatches = false;
      }
    }

    if (!everyRequestedValueMatches || (writeThrew && changedColumns.length < pendingWrites.length)) {
      return writeError_('write_failed', request, changedColumns);
    }
    return writeSuccess_(request, 'applied', changedColumns);
  } catch (_) {
    return writeError_('write_failed', request);
  }
}

function normalizedDesiredValue_(column, value) {
  if (value === null || (column === 'K' && value === '')) return null;
  if (column === 'K' || ((column === 'A' || column === 'J') && typeof value === 'string' && isValidIsoUtcDateTime_(value))) return new Date(value);
  return value;
}

function valuesMatch_(current, desired) {
  if (desired === null) return current === '' || current === null;
  if (desired instanceof Date) {
    if (current instanceof Date) return current.getTime() === desired.getTime();
    if (typeof current === 'string') return current === desired.toISOString();
    return false;
  }
  return typeof current === typeof desired && current === desired;
}

function headersMatch_(actual) {
  if (!Array.isArray(actual) || actual.length !== EXPECTED_REVIEW_HEADERS.length) return false;
  for (let index = 0; index < EXPECTED_REVIEW_HEADERS.length; index += 1) {
    if (actual[index] !== EXPECTED_REVIEW_HEADERS[index]) return false;
  }
  return true;
}

function writeSuccess_(request, result, changedColumns) {
  return {
    ok: true,
    requestId: request.requestId,
    ticketNumber: request.ticketNumber,
    result: result,
    changedColumns: changedColumns,
    summary: result === 'already_applied' ? 'القيم المطلوبة مطبقة مسبقاً.' : 'تم تطبيق القيم المطلوبة والتحقق منها.',
  };
}

function writeError_(code, request, changedColumns) {
  const payload = { ok: false, error: { code: code } };
  if (request && typeof request.requestId === 'string') payload.requestId = request.requestId;
  if (request && typeof request.ticketNumber === 'string') payload.ticketNumber = request.ticketNumber;
  if (Array.isArray(changedColumns)) payload.changedColumns = changedColumns;
  return payload;
}

function isPlainObject_(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys_(value, expectedKeys) {
  const actualKeys = Object.keys(value).sort();
  const wantedKeys = expectedKeys.slice().sort();
  if (actualKeys.length !== wantedKeys.length) return false;
  for (let index = 0; index < wantedKeys.length; index += 1) {
    if (actualKeys[index] !== wantedKeys[index]) return false;
  }
  return true;
}

function utf8ByteLength_(value) {
  return Utilities.newBlob(value, 'text/plain').getBytes().length;
}

function bytesToHex_(bytes) {
  return bytes.map(function (value) {
    return ('0' + ((value + 256) % 256).toString(16)).slice(-2);
  }).join('');
}

function constantTimeEquals_(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
