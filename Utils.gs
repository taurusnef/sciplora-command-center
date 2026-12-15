/**
 * Utils.gs — shared helpers: time, IDs, locking, API responses.
 * -----------------------------------------------------------------------------
 * Apps Script convention: functions ending in "_" are private. They cannot be
 * called from the browser via google.script.run, only from other server code.
 */

/* ============================== Time ============================== */

/**
 * Formats a Date as ISO-8601 in Asia/Jakarta with explicit offset,
 * e.g. "2026-12-11T14:05:09+07:00". All stored timestamps use this format.
 * @param {Date=} date defaults to now
 * @return {string}
 */
function toIso_(date) {
  var d = date || new Date();
  return Utilities.formatDate(d, CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss") + CONFIG.TZ_OFFSET;
}

/** @return {string} current time as ISO-8601 (+07:00). */
function nowIso_() {
  return toIso_(new Date());
}

/** @return {string} date part "yyyy-MM-dd" in Asia/Jakarta. */
function toDateKey_(date) {
  return Utilities.formatDate(date || new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/**
 * Parses a Date, ISO string, or "yyyy-MM-dd[ HH:mm[:ss]]" string.
 * Strings without an offset are interpreted as Asia/Jakarta local time.
 * @return {Date|null} null when the value cannot be parsed.
 */
function parseDate_(value) {
  if (value === null || value === undefined || value === '') return null;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? null : value;
  }
  var s = String(value).trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return null;
  var offset = m[7] || CONFIG.TZ_OFFSET;
  if (offset !== 'Z' && offset.indexOf(':') === -1) offset = offset.slice(0, 3) + ':' + offset.slice(3);
  var iso = m[1] + '-' + m[2] + '-' + m[3] + 'T' + (m[4] || '00') + ':' + (m[5] || '00') +
    ':' + (m[6] || '00') + offset;
  var d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  // Reject impossible calendar dates such as 2026-02-31 (Date rolls them over).
  var check = Utilities.formatDate(d, offset === 'Z' ? 'UTC' : CONFIG.TIMEZONE, 'yyyy-MM-dd');
  if (offset === CONFIG.TZ_OFFSET && check !== m[1] + '-' + m[2] + '-' + m[3]) return null;
  return d;
}

/* ============================== IDs ============================== */

/**
 * Generates "PREFIX-XXXXXXXX" (8 uppercase hex chars from a UUID).
 * Collision-checked by the caller against existing IDs.
 */
function generateId_(prefix) {
  var hex = Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
  return prefix + '-' + hex;
}

/* ============================== Locking ============================== */

var LOCK_DEPTH_ = 0;

/**
 * Runs fn while holding the script lock, so concurrent writes (two browser
 * tabs, a trigger and a user) never interleave. Re-entrant: nested calls in the
 * same execution reuse the lock already held.
 */
function withLock_(fn) {
  if (LOCK_DEPTH_ > 0) {
    LOCK_DEPTH_++;
    try { return fn(); } finally { LOCK_DEPTH_--; }
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    throw new Error('The system is busy (another operation holds the lock). Please try again in a moment.');
  }
  LOCK_DEPTH_ = 1;
  try {
    return fn();
  } finally {
    LOCK_DEPTH_ = 0;
    lock.releaseLock();
  }
}

/* ============================== API responses ============================== */

/** Error type for invalid input; its message is safe to show to users. */
function ValidationError(message) {
  this.name = 'ValidationError';
  this.message = message;
  this.stack = (new Error(message)).stack;
}
ValidationError.prototype = Object.create(Error.prototype);
ValidationError.prototype.constructor = ValidationError;

function ok_(data, message) {
  return { success: true, data: data === undefined ? {} : data, message: message || '' };
}

function fail_(message) {
  return { success: false, data: null, message: message || 'Unknown error' };
}

/**
 * Wraps a public API function: returns the standard response object, and logs
 * failures to ACTIVITY_LOG (best effort — logging never masks the real error).
 * @param {string} action name recorded in the activity log
 * @param {function(): {data: *, message: string}|*} fn
 */
function apiCall_(action, fn) {
  try {
    var result = fn();
    if (result && result.__response) return ok_(result.data, result.message);
    return ok_(result, '');
  } catch (e) {
    var message = (e && e.message) ? e.message : String(e);
    if (!(e instanceof ValidationError)) {
      console.error(action + ' failed: ' + message + (e && e.stack ? '\n' + e.stack : ''));
    }
    logActivity_(action, '', '', 'API call failed', 'FAILURE', message);
    return fail_(message);
  }
}

/** Helper for apiCall_ bodies that want a custom success message. */
function respond_(data, message) {
  return { __response: true, data: data, message: message };
}
