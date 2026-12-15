/**
 * ActivityLogger.gs — append-only audit trail in the ACTIVITY_LOG sheet.
 * -----------------------------------------------------------------------------
 * Logging is best effort: a failure to write a log entry is reported to the
 * Apps Script execution log (console) but never breaks the calling operation.
 */

/**
 * @param {string} action      e.g. "setupDatabase", "createEpisode"
 * @param {string} entityType  e.g. "EPISODE", "SYSTEM" (may be empty)
 * @param {string} entityId    affected record ID (may be empty)
 * @param {string} description human-readable summary
 * @param {string=} result     SUCCESS | FAILURE | INFO (default SUCCESS)
 * @param {string=} errorMessage
 * @return {boolean} true if the entry was written
 */
function logActivity_(action, entityType, entityId, description, result, errorMessage) {
  try {
    dbInsert_('ACTIVITY_LOG', {
      timestamp: nowIso_(),
      action: String(action || 'unknown').slice(0, 200),
      entity_type: String(entityType || '').slice(0, 100),
      entity_id: String(entityId || '').slice(0, 100),
      description: String(description || '').slice(0, 2000),
      result: result || 'SUCCESS',
      error_message: String(errorMessage || '').slice(0, 2000)
    });
    return true;
  } catch (e) {
    console.warn('logActivity_ could not write (' + action + '): ' + e.message);
    return false;
  }
}

/**
 * Returns the most recent log entries, newest first.
 * @param {number=} limit default 20, max 200
 */
function getRecentActivity_(limit) {
  var n = Math.max(1, Math.min(Number(limit) || 20, 200));
  // Reverse first so entries with the same second keep newest-first order
  // (rows are stored oldest first; Array.prototype.sort is stable in V8).
  var rows = dbFindAll_('ACTIVITY_LOG').reverse();
  rows.sort(function (a, b) { return a.timestamp < b.timestamp ? 1 : (a.timestamp > b.timestamp ? -1 : 0); });
  return rows.slice(0, n);
}
