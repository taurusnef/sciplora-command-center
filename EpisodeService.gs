/**
 * EpisodeService.gs — episode management API (Phase 1).
 * -----------------------------------------------------------------------------
 * Public (callable from the dashboard): getEpisodes, getEpisodeById,
 * createEpisode, updateEpisode, approveEpisode, deleteEpisode.
 *
 * All writes go through the Phase 0 data layer (dbInsert_/dbUpdate_/dbDelete_),
 * so schema validation, ID generation, timestamps, uniqueness and locking are
 * reused unchanged. This file only adds episode-specific rules.
 *
 * Phase 2 (AUTO-01): approveEpisode() also creates the episode's Drive folder
 * (7 subfolders) and its production record. createEpisodeFolder() does the
 * same for episodes approved before Phase 2, or repairs a missing folder.
 */

/** Fields a user may set from the dashboard. drive_folder_id is system-managed. */
var EPISODE_EDITABLE_ = ['episode_number', 'title', 'category', 'topic', 'hook',
  'description', 'story_summary', 'status'];

/** Extra length limits beyond the generic 50,000-character cell limit. */
var EPISODE_LIMITS_ = { title: 150, category: 80, topic: 120, hook: 300, description: 5000, story_summary: 5000 };

/* ============================== Public API ============================== */

/**
 * Lists all episodes, newest number first, each with production progress and
 * a per-platform publishing summary.
 * @return {{success, data: {episodes: Object[]}, message}}
 */
function getEpisodes() {
  return apiCall_('getEpisodes', function () {
    var ctx = loadEpisodeContext_();
    var list = ctx.episodes.map(function (ep) { return decorateEpisode_(ep, ctx); });
    list.sort(function (a, b) { return (Number(b.episode_number) || 0) - (Number(a.episode_number) || 0); });
    return { episodes: list };
  });
}

/**
 * One episode with everything linked to it.
 * @param {string} id episode_id
 */
function getEpisodeById(id) {
  return apiCall_('getEpisodeById', function () {
    var key = requireId_(id, 'episode_id');
    var ep = dbFindById_('EPISODES', key);
    if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
    var ctx = loadEpisodeContext_();
    var detail = decorateEpisode_(ep, ctx);
    detail.publications = ctx.publications.filter(function (p) { return p.episode_id === key; });
    detail.captions = dbFindAll_('CAPTIONS', { episode_id: key });
    detail.assets = dbFindAll_('ASSETS', { episode_id: key });
    detail.analyticsSnapshots = dbFindAll_('ANALYTICS', { episode_id: key }).length;
    detail.driveFolderUrl = folderUrl_(ep.drive_folder_id);
    return detail;
  });
}

/**
 * Creates an episode. episode_number defaults to (highest number + 1);
 * status defaults to IDEA.
 * @param {Object} data
 */
function createEpisode(data) {
  return apiCall_('createEpisode', function () {
    var input = pickFields_(data, EPISODE_EDITABLE_);
    if (isEmpty_(input.status)) input.status = 'IDEA';
    var created = withLock_(function () {
      if (isEmpty_(input.episode_number)) input.episode_number = nextEpisodeNumber_();
      validateEpisodeRules_(input);
      return dbInsert_('EPISODES', input);
    });
    logActivity_('createEpisode', 'EPISODE', created.episode_id,
      'Episode #' + created.episode_number + ' "' + created.title + '" created (' + created.status + ').', 'SUCCESS');
    return respond_(created, 'Episode #' + created.episode_number + ' created.');
  });
}

/**
 * Updates editable episode fields. Unknown and system fields are ignored.
 * @param {string} id episode_id
 * @param {Object} data
 */
function updateEpisode(id, data) {
  return apiCall_('updateEpisode', function () {
    var key = requireId_(id, 'episode_id');
    var patch = pickFields_(data, EPISODE_EDITABLE_);
    if (!Object.keys(patch).length) throw new ValidationError('Nothing to update.');
    var result = withLock_(function () {
      var before = dbFindById_('EPISODES', key);
      if (!before) throw new ValidationError('Episode "' + key + '" not found.');
      var merged = shallowCopy_(before);
      Object.keys(patch).forEach(function (k) { merged[k] = patch[k]; });
      validateEpisodeRules_(merged);
      return { before: before, after: dbUpdate_('EPISODES', key, patch) };
    });
    var desc = 'Episode #' + result.after.episode_number + ' updated.';
    if (result.before.status !== result.after.status) {
      desc += ' Status ' + result.before.status + ' → ' + result.after.status + '.';
    }
    logActivity_('updateEpisode', 'EPISODE', key, desc, 'SUCCESS');
    return respond_(result.after, 'Episode saved.');
  });
}

/**
 * Approves an episode (IDEA or ON HOLD → APPROVED) and runs AUTO-01:
 *   1. finds or creates the Drive folder EP###_<title> with 7 subfolders,
 *   2. creates the production record (all steps PENDING) if missing,
 *   3. stores drive_folder_id and the new status,
 *   4. logs the activity.
 * Drive work happens first: if it fails, the status is not changed, and a
 * partly created folder is reused on the next attempt (no duplicates).
 * @param {string} id episode_id
 */
function approveEpisode(id) {
  return apiCall_('approveEpisode', function () {
    var key = requireId_(id, 'episode_id');
    var res = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      if (ep.status !== 'IDEA' && ep.status !== 'ON HOLD') {
        throw new ValidationError('Only episodes with status IDEA or ON HOLD can be approved (current: ' + ep.status + ').');
      }
      var drive = ensureEpisodeFolder_(ep);
      var prod = ensureProductionRecord_(key);
      var updated = dbUpdate_('EPISODES', key, { status: 'APPROVED', drive_folder_id: drive.folder.getId() });
      return { ep: updated, drive: drive, productionCreated: prod.created };
    });
    logFolderResult_(res.ep, res.drive);
    logActivity_('approveEpisode', 'EPISODE', key, 'Episode #' + res.ep.episode_number + ' approved.' +
      (res.productionCreated ? ' Production record created.' : ''), 'SUCCESS');
    var out = shallowCopy_(res.ep);
    out.driveFolderUrl = folderUrl_(res.ep.drive_folder_id);
    out.folderCreated = res.drive.created;
    return respond_(out, 'Episode approved.' + (res.drive.created ? ' Drive folder created.' : ' Drive folder ready.'));
  });
}

/**
 * Creates (or repairs) the Drive folder of an episode without changing its
 * status. Safe to repeat: an existing folder is reused and only missing
 * subfolders are added. REJECTED episodes are refused.
 * @param {string} id episode_id
 */
function createEpisodeFolder(id) {
  return apiCall_('createEpisodeFolder', function () {
    var key = requireId_(id, 'episode_id');
    var res = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      if (ep.status === 'REJECTED') throw new ValidationError('Rejected episodes do not get a Drive folder.');
      var drive = ensureEpisodeFolder_(ep);
      var updated = String(ep.drive_folder_id) === drive.folder.getId() ? ep
        : dbUpdate_('EPISODES', key, { drive_folder_id: drive.folder.getId() });
      return { ep: updated, drive: drive };
    });
    logFolderResult_(res.ep, res.drive);
    var d = res.drive;
    var msg = d.created ? 'Drive folder created.' : (d.subfoldersCreated.length ? d.subfoldersCreated.length + ' missing subfolder(s) added.' : 'Drive folder is complete.');
    return respond_({ episode_id: key, drive_folder_id: res.ep.drive_folder_id, driveFolderUrl: folderUrl_(res.ep.drive_folder_id),
      created: d.created, adopted: d.adopted, subfoldersCreated: d.subfoldersCreated }, msg);
  });
}

/** Writes one activity-log line describing what ensureEpisodeFolder_ did. */
function logFolderResult_(ep, drive) {
  var parts = [];
  if (drive.created) parts.push('folder created');
  if (drive.adopted) parts.push('existing folder reused');
  if (!drive.created && !drive.adopted) parts.push('folder already linked');
  if (drive.subfoldersCreated.length) parts.push(drive.subfoldersCreated.length + ' subfolder(s) added');
  if (drive.replacedId) parts.push('previous folder ' + drive.replacedId + ' was unavailable');
  logActivity_('createEpisodeFolder', 'EPISODE', ep.episode_id,
    'Episode #' + ep.episode_number + ': ' + parts.join(', ') + '.', drive.replacedId ? 'INFO' : 'SUCCESS');
}

/**
 * Deletes an episode and its unpublished linked records (PRODUCTION,
 * PUBLISHING drafts, CAPTIONS, SCHEDULE).
 * Refused when the episode has a PUBLISHED publication or analytics history,
 * because ANALYTICS is append-only and must never be orphaned. A Drive folder,
 * if one exists, is never touched.
 * @param {string} id episode_id
 */
function deleteEpisode(id) {
  return apiCall_('deleteEpisode', function () {
    var key = requireId_(id, 'episode_id');
    var summary = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      var pubs = dbFindAll_('PUBLISHING', { episode_id: key });
      if (pubs.some(function (p) { return p.status === 'PUBLISHED'; })) {
        throw new ValidationError('This episode has been published on at least one platform and cannot be deleted. Set its status to ON HOLD or REJECTED instead.');
      }
      if (dbFindAll_('ANALYTICS', { episode_id: key }).length) {
        throw new ValidationError('This episode has analytics history and cannot be deleted.');
      }
      var removed = { PUBLISHING: 0, CAPTIONS: 0, SCHEDULE: 0, PRODUCTION: 0 };
      Object.keys(removed).forEach(function (table) {
        var idField = SCHEMA[table].idField;
        dbFindAll_(table, { episode_id: key }).forEach(function (rec) {
          dbDelete_(table, rec[idField]);
          removed[table]++;
        });
      });
      dbDelete_('EPISODES', key);
      return { episode: ep, removed: removed, note: pubs.map(ytUnchangedNote_).filter(Boolean)[0] || '' };
    });
    var r = summary.removed;
    logActivity_('deleteEpisode', 'EPISODE', key, 'Episode #' + summary.episode.episode_number + ' "' +
      summary.episode.title + '" deleted with ' + r.PUBLISHING + ' publication(s), ' + r.CAPTIONS +
      ' caption(s), ' + r.SCHEDULE + ' schedule(s), ' + r.PRODUCTION + ' production record(s).', 'SUCCESS');
    return respond_({ episode_id: key, removed: r }, ('Episode deleted. ' + summary.note).trim());
  });
}

/* ============================== Helpers ============================== */

/** Loads the tables needed to decorate episodes, once per request. */
function loadEpisodeContext_() {
  var production = {};
  dbFindAll_('PRODUCTION').forEach(function (p) { production[p.episode_id] = p; });
  return {
    episodes: dbFindAll_('EPISODES'),
    publications: dbFindAll_('PUBLISHING'),
    production: production
  };
}

/** Adds production progress and publishing summary to an episode record. */
function decorateEpisode_(ep, ctx) {
  var out = shallowCopy_(ep);
  var prod = ctx.production[ep.episode_id];
  out.production = prod ? {
    production_id: prod.production_id,
    completion: Number(prod.completion_percentage) || 0,
    exists: true
  } : { production_id: '', completion: 0, exists: false };

  var platforms = {};
  var published = 0, scheduled = 0;
  ctx.publications.forEach(function (p) {
    if (p.episode_id !== ep.episode_id) return;
    platforms[p.platform] = p.status;
    if (p.status === 'PUBLISHED') published++;
    if (p.status === 'SCHEDULED') scheduled++;
  });
  out.publishing = {
    total: Object.keys(platforms).length,
    published: published,
    scheduled: scheduled,
    platforms: platforms
  };
  return out;
}

/** Episode-specific rules on top of the schema validation. */
function validateEpisodeRules_(rec) {
  var errors = [];
  var n = Number(rec.episode_number);
  if (!isEmpty_(rec.episode_number) && (!isFinite(n) || n < 1 || n > 9999 || Math.floor(n) !== n)) {
    errors.push('Episode number must be a whole number between 1 and 9999.');
  }
  Object.keys(EPISODE_LIMITS_).forEach(function (f) {
    if (rec[f] !== undefined && String(rec[f]).trim().length > EPISODE_LIMITS_[f]) {
      errors.push(f + ' must be at most ' + EPISODE_LIMITS_[f] + ' characters.');
    }
  });
  if (errors.length) throw new ValidationError(errors.join(' '));
}

/** @return {number} highest episode_number + 1 (1 for an empty table). */
function nextEpisodeNumber_() {
  var max = 0;
  dbFindAll_('EPISODES').forEach(function (e) { max = Math.max(max, Number(e.episode_number) || 0); });
  return max + 1;
}

/**
 * Copies only allowed keys from browser input.
 * @throws {ValidationError} when data is not a plain object
 */
function pickFields_(data, allowed) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError('Invalid request data.');
  }
  var out = {};
  allowed.forEach(function (k) { if (data.hasOwnProperty(k)) out[k] = data[k]; });
  return out;
}
