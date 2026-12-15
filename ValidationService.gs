/**
 * ValidationService.gs — schema-driven input validation and normalization.
 * -----------------------------------------------------------------------------
 * Every write to the database passes through normalizeRecord_(), so the
 * backend never trusts values coming from the browser.
 */

var MAX_CELL_CHARS_ = 50000; // Google Sheets hard limit per cell.

/**
 * Validates and normalizes a record against a sheet schema.
 *
 * @param {string} sheetName key of SCHEMA
 * @param {Object} data       input fields (unknown keys are ignored)
 * @return {Object} record with every schema column present
 * @throws {ValidationError}
 */
function normalizeRecord_(sheetName, data) {
  var schema = getSchema_(sheetName);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError(sheetName + ': record must be an object.');
  }
  var errors = [];
  var record = {};

  schema.columns.forEach(function (col) {
    var raw = data.hasOwnProperty(col) ? data[col] : '';
    try {
      record[col] = normalizeValue_(schema, col, raw);
    } catch (e) {
      errors.push(e.message);
    }
  });

  (schema.required || []).forEach(function (col) {
    if (isEmpty_(record[col])) errors.push(col + ' is required.');
  });

  if (errors.length) {
    throw new ValidationError(sheetName + ': ' + errors.join(' '));
  }
  return record;
}

/** Normalizes one value according to its column type. Throws Error on bad input. */
function normalizeValue_(schema, col, raw) {
  if (raw === null || raw === undefined) raw = '';

  if (schema.booleans && schema.booleans.indexOf(col) !== -1) {
    if (raw === true || raw === false) return raw;
    var b = String(raw).trim().toUpperCase();
    if (b === '' || b === 'FALSE' || b === '0' || b === 'NO') return false;
    if (b === 'TRUE' || b === '1' || b === 'YES') return true;
    throw new Error(col + ' must be true or false.');
  }

  if (schema.numbers && schema.numbers.indexOf(col) !== -1) {
    if (raw === '' || (typeof raw === 'string' && raw.trim() === '')) return '';
    var n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(',', '.'));
    if (typeof n !== 'number' || !isFinite(n)) throw new Error(col + ' must be a number.');
    if (n < 0) throw new Error(col + ' must not be negative.');
    return n;
  }

  if (schema.timestamps && schema.timestamps.indexOf(col) !== -1) {
    if (raw === '') return '';
    var d = parseDate_(raw);
    if (!d) throw new Error(col + ' must be a valid date/time (e.g. 2026-12-11T17:00:00+07:00).');
    return toIso_(d);
  }

  if (Object.prototype.toString.call(raw) === '[object Date]') {
    throw new Error(col + ' must be text, not a date.');
  }
  if (typeof raw === 'object') throw new Error(col + ' must be text.');

  var s = String(raw).trim();

  if (schema.enums && schema.enums[col]) {
    if (s === '') return '';
    var upper = s.toUpperCase();
    if (schema.enums[col].indexOf(upper) === -1) {
      throw new Error(col + ' must be one of: ' + schema.enums[col].join(', ') + '.');
    }
    return upper;
  }

  if (s.length > MAX_CELL_CHARS_) {
    throw new Error(col + ' is too long (max ' + MAX_CELL_CHARS_ + ' characters).');
  }
  return s;
}

/** @return {boolean} true for '', null, undefined, or whitespace-only strings. */
function isEmpty_(v) {
  return v === '' || v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** Ensures an ID argument is a non-empty string. */
function requireId_(id, label) {
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new ValidationError((label || 'id') + ' is required.');
  }
  var s = String(id).trim();
  if (!s) throw new ValidationError((label || 'id') + ' is required.');
  return s;
}

/** @return {Object} schema for a sheet, or throws for unknown sheet names. */
function getSchema_(sheetName) {
  var schema = SCHEMA[sheetName];
  if (!schema) throw new ValidationError('Unknown table: ' + sheetName);
  return schema;
}
