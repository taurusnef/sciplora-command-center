/**
 * Database.gs — Google Sheets data layer for SciPlora Command Center.
 * -----------------------------------------------------------------------------
 * Responsibilities:
 *   - Locate (or create) the SCIPLORA_DATABASE spreadsheet.
 *   - Create / verify sheets and headers from SCHEMA (Config.gs).
 *   - Generic CRUD: dbInsert_, dbFindAll_, dbFindById_, dbUpdate_, dbDelete_.
 *   - Settings helpers: getSetting_, setSetting_.
 *
 * Design rules:
 *   - Records are addressed by their ID column, never by row number. Row
 *     numbers are looked up fresh inside the lock on every write.
 *   - Columns are mapped by header name, so extra trailing columns are safe.
 *   - Text, ID and timestamp cells are written with the "@" (plain text) number
 *     format, so Sheets never converts "2026-12-11T..." into a Date or "007"
 *     into 7.
 *   - All writes run inside withLock_() (LockService script lock).
 *   - Setup never clears, reorders or deletes existing data.
 */

/** Test hook: when set, all database calls use this spreadsheet. */
var DB_OVERRIDE_ = null;

/**
 * Per-execution cache of the opened spreadsheet (Phase 1). A dashboard call
 * reads several tables; opening the spreadsheet once saves an openById round
 * trip per table. Globals reset on every Apps Script execution, so the cache
 * never outlives one request.
 */
var DB_CACHE_ = null;

/* ========================= Spreadsheet access ========================= */

/**
 * Returns the database spreadsheet. Requires setupDatabase() to have run once.
 * @return {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getDatabase_() {
  if (DB_OVERRIDE_) return DB_OVERRIDE_;
  var id = PropertiesService.getScriptProperties().getProperty(CONFIG.PROP_DB_ID);
  if (!id) {
    throw new Error('Database is not initialized. Run setupDatabase() from the Apps Script editor first.');
  }
  if (DB_CACHE_ && DB_CACHE_.id === id) return DB_CACHE_.ss;
  try {
    var ss = SpreadsheetApp.openById(id);
    DB_CACHE_ = { id: id, ss: ss };
    return ss;
  } catch (e) {
    throw new Error('Cannot open database spreadsheet (ID ' + id + '). It may have been deleted or ' +
      'access was removed. Restore it from Drive trash, or clear Script Property ' +
      CONFIG.PROP_DB_ID + ' and run setupDatabase() again.');
  }
}

/**
 * Finds the database spreadsheet, or creates it inside the root folder.
 * Order: Script Property ID → single existing file named SCIPLORA_DATABASE →
 * new spreadsheet. Refuses to guess if several files share the name.
 * @return {{spreadsheet: Object, created: boolean}}
 */
function ensureDatabaseSpreadsheet_(rootFolder) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(CONFIG.PROP_DB_ID);
  if (id) {
    return { spreadsheet: getDatabase_(), created: false };
  }

  var matches = [];
  var it = DriveApp.getFilesByName(CONFIG.DB_NAME);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed() && f.getMimeType() === MimeType.GOOGLE_SHEETS) matches.push(f);
  }
  if (matches.length > 1) {
    throw new Error('Found ' + matches.length + ' spreadsheets named ' + CONFIG.DB_NAME +
      '. Rename or remove the extra copies, or set Script Property ' + CONFIG.PROP_DB_ID +
      ' to the correct spreadsheet ID, then run setupDatabase() again.');
  }

  var ss, created = false;
  if (matches.length === 1) {
    ss = SpreadsheetApp.openById(matches[0].getId());
  } else {
    ss = SpreadsheetApp.create(CONFIG.DB_NAME);
    created = true;
    if (rootFolder) DriveApp.getFileById(ss.getId()).moveTo(rootFolder);
  }
  props.setProperty(CONFIG.PROP_DB_ID, ss.getId());
  return { spreadsheet: ss, created: created };
}

/** @return {Sheet} the named sheet, or throws a helpful error. */
function getSheet_(sheetName) {
  getSchema_(sheetName);
  var sheet = getDatabase_().getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('Sheet ' + sheetName + ' is missing. Run setupDatabase() to repair the database.');
  }
  return sheet;
}

/* ========================= Schema setup ========================= */

/**
 * Creates missing sheets and headers in a spreadsheet. Safe to run repeatedly.
 * @param {Spreadsheet} ss
 * @return {Object<string, {status: string, detail: string}>} per-sheet report
 *   status ∈ created | headers_written | columns_added | ok | error
 */
function setupSchema_(ss) {
  var report = {};
  SHEET_ORDER.forEach(function (name, index) {
    try {
      report[name] = ensureSheet_(ss, name, index);
    } catch (e) {
      report[name] = { status: 'error', detail: e.message };
    }
  });
  if (ss.getSpreadsheetTimeZone && ss.getSpreadsheetTimeZone() !== CONFIG.TIMEZONE) {
    ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
  }
  removeDefaultSheet_(ss);
  return report;
}

/** Creates or repairs one sheet's header row. Never modifies data rows. */
function ensureSheet_(ss, name, index) {
  var expected = SCHEMA[name].columns;
  var sheet = ss.getSheetByName(name);

  if (!sheet) {
    sheet = ss.insertSheet(name, Math.min(index, ss.getSheets().length));
    writeHeaders_(sheet, expected, 1);
    applySheetFormatting_(sheet, name, true);
    return { status: 'created', detail: expected.length + ' columns' };
  }

  var actual = readHeaders_(sheet);
  if (actual.length === 0) {
    if (sheet.getLastRow() > 0) {
      throw new Error('Row 1 is empty but the sheet contains data. Fix headers manually.');
    }
    writeHeaders_(sheet, expected, 1);
    applySheetFormatting_(sheet, name, true);
    return { status: 'headers_written', detail: expected.length + ' columns' };
  }

  var cmp = compareHeaders_(actual, expected);
  if (cmp.mismatch) {
    // Refuse to touch a sheet whose columns do not match: data could be misaligned.
    throw new Error('Header mismatch at column ' + (cmp.mismatchIndex + 1) + ': expected "' +
      expected[cmp.mismatchIndex] + '", found "' + actual[cmp.mismatchIndex] +
      '". Sheet left unchanged; fix the header row manually.');
  }
  if (cmp.missing.length) {
    if (sheet.getMaxColumns() < expected.length) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), expected.length - sheet.getMaxColumns());
    }
    writeHeaders_(sheet, cmp.missing, actual.length + 1);
    applySheetFormatting_(sheet, name, false);
    return { status: 'columns_added', detail: 'Added: ' + cmp.missing.join(', ') };
  }
  applySheetFormatting_(sheet, name, false);
  return {
    status: 'ok',
    detail: cmp.extra.length ? 'Extra columns kept: ' + cmp.extra.join(', ') : ''
  };
}

/**
 * Compares header rows. Existing headers must equal the start of the expected
 * list. Missing trailing columns can be appended; unknown trailing columns are
 * tolerated (kept, ignored by the app).
 */
function compareHeaders_(actual, expected) {
  var n = Math.min(actual.length, expected.length);
  for (var i = 0; i < n; i++) {
    if (actual[i] !== expected[i]) {
      return { mismatch: true, mismatchIndex: i, missing: [], extra: [] };
    }
  }
  return {
    mismatch: false,
    missing: expected.slice(actual.length),
    extra: actual.slice(expected.length)
  };
}

/** @return {string[]} trimmed header names from row 1 (empty if none). */
function readHeaders_(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol === 0) return [];
  var row = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h).trim();
  });
  while (row.length && row[row.length - 1] === '') row.pop();
  return row;
}

function writeHeaders_(sheet, headers, startCol) {
  var range = sheet.getRange(1, startCol, 1, headers.length);
  range.setNumberFormat('@');
  range.setValues([headers]);
}

/** Styles the header row; on new sheets also sets per-column number formats. */
function applySheetFormatting_(sheet, name, isNew) {
  var cols = SCHEMA[name].columns.length;
  var header = sheet.getRange(1, 1, 1, cols);
  header.setFontWeight('bold');
  header.setBackground('#E6D4BD');
  header.setFontColor('#33302C');
  sheet.setFrozenRows(1);
  if (isNew && sheet.getMaxRows() > 1) {
    var formats = columnFormats_(name);
    sheet.getRange(2, 1, sheet.getMaxRows() - 1, cols)
      .setNumberFormats(repeatRow_(formats, sheet.getMaxRows() - 1));
  }
}

/** Per-column number format: plain text for everything except numbers/booleans. */
function columnFormats_(name) {
  var schema = SCHEMA[name];
  return schema.columns.map(function (col) {
    if (schema.numbers && schema.numbers.indexOf(col) !== -1) return 'General';
    if (schema.booleans && schema.booleans.indexOf(col) !== -1) return 'General';
    return '@';
  });
}

function repeatRow_(row, times) {
  var out = [];
  for (var i = 0; i < times; i++) out.push(row);
  return out;
}

/** Deletes the default "Sheet1" only if it is empty and not part of the schema. */
function removeDefaultSheet_(ss) {
  ['Sheet1', 'Sheet 1', 'Lembar1', 'Lembar 1'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && !SCHEMA[n] && s.getLastRow() === 0 && s.getLastColumn() === 0 && ss.getSheets().length > 1) {
      ss.deleteSheet(s);
    }
  });
}

/* ========================= Reading ========================= */

/**
 * Reads a whole table once.
 * @return {{sheet: Sheet, headers: string[], rows: Array<{rowIndex: number, record: Object}>}}
 *   rowIndex is the 1-based sheet row, valid only until the next write.
 */
function readTable_(sheetName) {
  var schema = getSchema_(sheetName);
  var sheet = getSheet_(sheetName);
  var headers = readHeaders_(sheet);
  var lastRow = sheet.getLastRow();
  var rows = [];
  if (lastRow >= 2 && headers.length) {
    var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    for (var r = 0; r < values.length; r++) {
      var rec = {};
      var blank = true;
      schema.columns.forEach(function (col) {
        var idx = headers.indexOf(col);
        var v = idx === -1 ? '' : fromCell_(schema, col, values[r][idx]);
        if (v !== '' && v !== false) blank = false;
        rec[col] = v;
      });
      if (!blank) rows.push({ rowIndex: r + 2, record: rec });
    }
  }
  return { sheet: sheet, headers: headers, rows: rows };
}

/** Converts a raw cell value into the app's representation. */
function fromCell_(schema, col, v) {
  if (Object.prototype.toString.call(v) === '[object Date]') {
    // A text cell was converted to Date (e.g. edited by hand). Normalize back.
    return toIso_(v);
  }
  if (schema.booleans && schema.booleans.indexOf(col) !== -1) {
    return v === true || String(v).toUpperCase() === 'TRUE';
  }
  if (schema.numbers && schema.numbers.indexOf(col) !== -1) {
    if (v === '' || v === null) return '';
    var n = Number(v);
    return isFinite(n) ? n : '';
  }
  return v === null || v === undefined ? '' : (typeof v === 'string' ? v : String(v));
}

/**
 * @param {string} sheetName
 * @param {(Object|function(Object): boolean)=} filter field→value map (exact,
 *   case-insensitive for strings) or predicate
 * @return {Object[]} records
 */
function dbFindAll_(sheetName, filter) {
  var records = readTable_(sheetName).rows.map(function (r) { return r.record; });
  if (!filter) return records;
  if (typeof filter === 'function') return records.filter(filter);
  var keys = Object.keys(filter);
  return records.filter(function (rec) {
    return keys.every(function (k) { return sameValue_(rec[k], filter[k]); });
  });
}

/** @return {Object|null} record with the given ID, or null. */
function dbFindById_(sheetName, id) {
  var schema = getSchema_(sheetName);
  var key = requireId_(id, schema.idField);
  var rows = readTable_(sheetName).rows;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].record[schema.idField]) === key) return rows[i].record;
  }
  return null;
}

/* ========================= Writing ========================= */

/**
 * Inserts a record. Generates the ID (if the table uses prefixed IDs and none
 * was given), fills created/updated timestamps, validates, checks uniqueness.
 * @return {Object} the stored record
 * @throws {ValidationError} on invalid or duplicate data
 */
function dbInsert_(sheetName, data) {
  var schema = getSchema_(sheetName);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError(sheetName + ': record must be an object.');
  }
  return withLock_(function () {
    var table = readTable_(sheetName);
    var input = shallowCopy_(data);
    var now = nowIso_();
    if (schema.autoCreated) input[schema.autoCreated] = now;
    if (schema.autoUpdated) input[schema.autoUpdated] = now;

    var existingIds = {};
    table.rows.forEach(function (r) { existingIds[String(r.record[schema.idField])] = true; });

    if (schema.idPrefix) {
      if (isEmpty_(input[schema.idField])) {
        var newId;
        do { newId = generateId_(schema.idPrefix); } while (existingIds[newId]);
        input[schema.idField] = newId;
      }
    }
    var record = normalizeRecord_(sheetName, input);
    var id = String(record[schema.idField]);
    if (!id) throw new ValidationError(sheetName + ': ' + schema.idField + ' is required.');
    if (existingIds[id]) throw new ValidationError(sheetName + ': ' + schema.idField + ' "' + id + '" already exists.');
    assertUnique_(sheetName, schema, table.rows, record, null);

    writeRow_(table.sheet, table.headers, sheetName, table.sheet.getLastRow() + 1, record);
    return record;
  });
}

/**
 * Updates fields of an existing record. The ID and created timestamp cannot
 * change. Append-only tables (ANALYTICS, ACTIVITY_LOG) refuse updates.
 * @return {Object} the updated record
 */
function dbUpdate_(sheetName, id, patch) {
  var schema = getSchema_(sheetName);
  var key = requireId_(id, schema.idField);
  if (schema.appendOnly) {
    throw new ValidationError(sheetName + ' is append-only; records cannot be edited (history is preserved).');
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ValidationError('Update data must be an object.');
  }
  return withLock_(function () {
    var table = readTable_(sheetName);
    var found = findRow_(table, schema, key);
    if (!found) throw new ValidationError(sheetName + ': record "' + key + '" not found.');

    if (patch.hasOwnProperty(schema.idField) && String(patch[schema.idField]).trim() !== key) {
      throw new ValidationError(sheetName + ': ' + schema.idField + ' cannot be changed.');
    }
    var merged = shallowCopy_(found.record);
    Object.keys(patch).forEach(function (k) {
      if (schema.columns.indexOf(k) === -1) return;          // ignore unknown fields
      if (k === schema.autoCreated || k === schema.idField) return; // immutable
      merged[k] = patch[k];
    });
    if (schema.autoUpdated) merged[schema.autoUpdated] = nowIso_();

    var record = normalizeRecord_(sheetName, merged);
    assertUnique_(sheetName, schema, table.rows, record, found.rowIndex);
    writeRow_(table.sheet, table.headers, sheetName, found.rowIndex, record);
    return record;
  });
}

/**
 * Deletes a record by ID (row located inside the lock, so concurrent deletes
 * cannot remove the wrong row). Append-only tables refuse deletion.
 * @return {Object} the deleted record
 */
function dbDelete_(sheetName, id) {
  var schema = getSchema_(sheetName);
  var key = requireId_(id, schema.idField);
  if (schema.appendOnly) {
    throw new ValidationError(sheetName + ' is append-only; records cannot be deleted (history is preserved).');
  }
  return withLock_(function () {
    var table = readTable_(sheetName);
    var found = findRow_(table, schema, key);
    if (!found) throw new ValidationError(sheetName + ': record "' + key + '" not found.');
    table.sheet.deleteRow(found.rowIndex);
    return found.record;
  });
}

function findRow_(table, schema, key) {
  for (var i = 0; i < table.rows.length; i++) {
    if (String(table.rows[i].record[schema.idField]) === key) return table.rows[i];
  }
  return null;
}

/**
 * Enforces SCHEMA.unique groups. A group is skipped when any of its fields is
 * empty (e.g. an asset without a Drive file yet).
 */
function assertUnique_(sheetName, schema, rows, record, ownRowIndex) {
  (schema.unique || []).forEach(function (group) {
    if (group.some(function (c) { return isEmpty_(record[c]); })) return;
    var clash = rows.some(function (r) {
      if (r.rowIndex === ownRowIndex) return false;
      return group.every(function (c) { return sameValue_(r.record[c], record[c]); });
    });
    if (clash) {
      throw new ValidationError(sheetName + ': a record with the same ' + group.join(' + ') +
        ' already exists (' + group.map(function (c) { return record[c]; }).join(' / ') + ').');
    }
  });
}

/** Equality used for filters and uniqueness: numbers numerically, text case-insensitively. */
function sameValue_(a, b) {
  if (typeof a === 'number' || typeof b === 'number') {
    return a !== '' && b !== '' && Number(a) === Number(b);
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a).toUpperCase() === String(b).toUpperCase();
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/**
 * Writes one record into a row: sets number formats first (text cells stay
 * text), then values. Grows the sheet if needed.
 */
function writeRow_(sheet, headers, sheetName, rowIndex, record) {
  var schema = SCHEMA[sheetName];
  if (rowIndex > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), Math.max(100, rowIndex - sheet.getMaxRows()));
  }
  var formats = columnFormats_(sheetName);
  var rowFormats = headers.map(function (h) {
    var i = schema.columns.indexOf(h);
    return i === -1 ? '@' : formats[i];
  });
  var rowValues = headers.map(function (h) {
    return schema.columns.indexOf(h) === -1 ? '' : toCell_(record[h]);
  });
  var range = sheet.getRange(rowIndex, 1, 1, headers.length);
  range.setNumberFormats([rowFormats]);
  range.setValues([rowValues]);
}

/** Prevents formula injection: a leading "=" would be evaluated by Sheets. */
function toCell_(v) {
  if (typeof v === 'string' && /^[=]/.test(v)) return "'" + v;
  return v;
}

function shallowCopy_(o) {
  var out = {};
  if (o) Object.keys(o).forEach(function (k) { out[k] = o[k]; });
  return out;
}

/* ========================= Settings ========================= */

/**
 * Reads a setting value. JSON arrays/objects are parsed automatically.
 * @return {*} value, or defaultValue if missing/empty
 */
function getSetting_(key, defaultValue) {
  var rec = dbFindById_('SETTINGS', key);
  if (!rec || rec.setting_value === '') return defaultValue === undefined ? '' : defaultValue;
  var v = String(rec.setting_value);
  if (/^[\[{]/.test(v)) {
    try { return JSON.parse(v); } catch (e) { /* not JSON: return raw string */ }
  }
  return v;
}

/** Creates or updates a setting. Objects/arrays are stored as JSON. */
function setSetting_(key, value, category, description) {
  var stored = (value !== null && typeof value === 'object') ? JSON.stringify(value) : String(value);
  return withLock_(function () {
    var existing = dbFindById_('SETTINGS', key);
    if (existing) {
      var patch = { setting_value: stored };
      if (category) patch.category = category;
      if (description) patch.description = description;
      return dbUpdate_('SETTINGS', key, patch);
    }
    return dbInsert_('SETTINGS', {
      setting_key: key, setting_value: stored,
      category: category || 'custom', description: description || ''
    });
  });
}

/**
 * Inserts DEFAULT_SETTINGS keys that do not exist yet. Existing values are
 * never overwritten.
 * @return {string[]} keys that were added
 */
function seedDefaultSettings_() {
  return withLock_(function () {
    var existing = {};
    dbFindAll_('SETTINGS').forEach(function (s) { existing[s.setting_key] = true; });
    var added = [];
    DEFAULT_SETTINGS.forEach(function (row) {
      if (existing[row[0]]) return;
      dbInsert_('SETTINGS', { setting_key: row[0], setting_value: row[1], category: row[2], description: row[3] });
      added.push(row[0]);
    });
    return added;
  });
}

/* ========================= Verification ========================= */

/**
 * Read-only structural check of a spreadsheet against SCHEMA.
 * @return {{healthy: boolean, sheets: Object, issues: string[], warnings: string[]}}
 */
function verifySchema_(ss) {
  var result = { healthy: true, sheets: {}, issues: [], warnings: [] };
  SHEET_ORDER.forEach(function (name) {
    var schema = SCHEMA[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      result.sheets[name] = { exists: false, rows: 0 };
      result.issues.push(name + ': sheet missing.');
      return;
    }
    var headers = readHeaders_(sheet);
    var cmp = compareHeaders_(headers, schema.columns);
    var info = { exists: true, headersOk: !cmp.mismatch && cmp.missing.length === 0, rows: 0 };
    result.sheets[name] = info;
    if (cmp.mismatch) {
      result.issues.push(name + ': header mismatch at column ' + (cmp.mismatchIndex + 1) +
        ' (expected "' + schema.columns[cmp.mismatchIndex] + '", found "' + headers[cmp.mismatchIndex] + '").');
      return;
    }
    if (cmp.missing.length) result.issues.push(name + ': missing columns ' + cmp.missing.join(', ') + '.');
    if (cmp.extra.length) result.warnings.push(name + ': extra columns ' + cmp.extra.join(', ') + ' (ignored).');

    // Data integrity: duplicate IDs, empty IDs, unique-group violations.
    var prev = DB_OVERRIDE_;
    DB_OVERRIDE_ = ss;
    try {
      var rows = readTable_(name).rows;
      info.rows = rows.length;
      var seen = {};
      rows.forEach(function (r) {
        var id = String(r.record[schema.idField]);
        if (!id) result.issues.push(name + ': row ' + r.rowIndex + ' has an empty ' + schema.idField + '.');
        else if (seen[id]) result.issues.push(name + ': duplicate ' + schema.idField + ' "' + id + '" (rows ' + seen[id] + ' and ' + r.rowIndex + ').');
        else seen[id] = r.rowIndex;
      });
      (schema.unique || []).forEach(function (group) {
        var keys = {};
        rows.forEach(function (r) {
          if (group.some(function (c) { return isEmpty_(r.record[c]); })) return;
          var k = group.map(function (c) { return String(r.record[c]).trim().toLowerCase(); }).join('\u0001');
          if (keys[k]) result.issues.push(name + ': duplicate ' + group.join(' + ') + ' (rows ' + keys[k] + ' and ' + r.rowIndex + ').');
          else keys[k] = r.rowIndex;
        });
      });
    } finally {
      DB_OVERRIDE_ = prev;
    }
  });

  if (ss.getSheetByName('SETTINGS')) {
    var prev2 = DB_OVERRIDE_;
    DB_OVERRIDE_ = ss;
    try {
      var keys = {};
      dbFindAll_('SETTINGS').forEach(function (s) { keys[s.setting_key] = true; });
      var missing = DEFAULT_SETTINGS.filter(function (r) { return !keys[r[0]]; }).map(function (r) { return r[0]; });
      if (missing.length) result.warnings.push('SETTINGS: missing default keys ' + missing.join(', ') + ' (run setupDatabase()).');
    } catch (e) {
      // Header issues already reported above.
    } finally {
      DB_OVERRIDE_ = prev2;
    }
  }
  result.healthy = result.issues.length === 0;
  return result;
}
