/**
 * PublishingService.gs — publication records per platform (Phase 1 UI support).
 * -----------------------------------------------------------------------------
 * Public: getPublishingData (alias getPublishingQueue), createPublication,
 * createPublicationsForEpisode, updatePublication, markAsPublished, getCaptions.
 *
 * This is record keeping only. Nothing here posts to any social platform;
 * videos are published with each platform's native scheduler and the result
 * (URL, status) is recorded here. Automatic publishing is out of scope.
 *
 * One PUBLISHING row per episode + platform (enforced by SCHEMA).
 *
 * Phase 3: PUBLISHED records get platform_post_id from the post URL when it
 * is empty, and last_error is cleared (see PublishingWorkflow.gs).
 *
 * Phase 2: every write also syncs the publication's SCHEDULE row
 * (syncScheduleForPublication_ in Scheduler.gs), so the calendar and the
 * daily reminder follow the publication's date and status.
 */

var PUBLICATION_CREATE_FIELDS_ = ['episode_id', 'platform', 'scheduled_at', 'caption', 'hashtags',
  'video_url', 'cover_url', 'status', 'post_url', 'platform_post_id'];
var PUBLICATION_EDIT_FIELDS_ = ['scheduled_at', 'caption', 'hashtags', 'video_url', 'cover_url',
  'status', 'post_url', 'platform_post_id'];
var PUBLICATION_LIMITS_ = { caption: 5000, hashtags: 500, platform_post_id: 200 };

/* ============================== Public API ============================== */

/**
 * Everything the Publishing page needs in one call.
 * @return data: { publications, captions, schedule, platformSummary, statusCounts, platformsEnabled }
 */
function getPublishingData() {
  return apiCall_('getPublishingData', function () {
    var episodes = {};
    dbFindAll_('EPISODES').forEach(function (e) { episodes[e.episode_id] = e; });
    var label = function (rec) {
      var ep = episodes[rec.episode_id];
      rec.episode_number = ep ? ep.episode_number : '';
      rec.episode_title = ep ? ep.title : '(deleted episode)';
      return rec;
    };
    var publications = dbFindAll_('PUBLISHING').map(label);
    publications.sort(function (a, b) {
      // Scheduled items first by date, unscheduled after.
      if (a.scheduled_at && b.scheduled_at) return a.scheduled_at < b.scheduled_at ? -1 : (a.scheduled_at > b.scheduled_at ? 1 : 0);
      if (a.scheduled_at) return -1;
      if (b.scheduled_at) return 1;
      return (Number(b.episode_number) || 0) - (Number(a.episode_number) || 0);
    });

    var platformSummary = {};
    ENUMS.PLATFORM.forEach(function (p) {
      platformSummary[p] = { label: PLATFORM_LABELS[p], total: 0 };
      ENUMS.PUBLICATION_STATUS.forEach(function (s) { platformSummary[p][s] = 0; });
    });
    var statusCounts = {};
    ENUMS.PUBLICATION_STATUS.forEach(function (s) { statusCounts[s] = 0; });
    publications.forEach(function (p) {
      if (platformSummary[p.platform]) {
        platformSummary[p.platform].total++;
        platformSummary[p.platform][p.status]++;
      }
      if (statusCounts.hasOwnProperty(p.status)) statusCounts[p.status]++;
    });

    return {
      publications: publications,
      captions: dbFindAll_('CAPTIONS').map(label),
      schedule: dbFindAll_('SCHEDULE').map(label),
      platformSummary: platformSummary,
      statusCounts: statusCounts,
      platformsEnabled: enabledPlatforms_()
    };
  });
}

/** Alias kept for the name used in the master specification. */
function getPublishingQueue() {
  return getPublishingData();
}

/**
 * Creates one publication record.
 * @param {Object} data needs episode_id and platform; status defaults to DRAFT
 */
function createPublication(data) {
  return apiCall_('createPublication', function () {
    var input = pickFields_(data, PUBLICATION_CREATE_FIELDS_);
    if (isEmpty_(input.status)) input.status = 'DRAFT';
    var created = withLock_(function () {
      var ep = dbFindById_('EPISODES', requireId_(input.episode_id, 'episode_id'));
      if (!ep) throw new ValidationError('Episode "' + input.episode_id + '" not found.');
      var rec = normalizeRecord_('PUBLISHING', input);
      applyPublicationRules_(rec, null);
      var saved = dbInsert_('PUBLISHING', rec);
      syncScheduleForPublication_(saved);
      return saved;
    });
    logActivity_('createPublication', 'PUBLICATION', created.publication_id,
      PLATFORM_LABELS[created.platform] + ' record created for episode ' + created.episode_id + ' (' + created.status + ').', 'SUCCESS');
    return respond_(created, PLATFORM_LABELS[created.platform] + ' record created.');
  });
}

/**
 * Creates DRAFT records for every enabled platform that the episode does not
 * have yet. Existing records are left alone.
 * @param {string} episodeId
 */
function createPublicationsForEpisode(episodeId) {
  return apiCall_('createPublicationsForEpisode', function () {
    var key = requireId_(episodeId, 'episode_id');
    var created = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      var have = {};
      dbFindAll_('PUBLISHING', { episode_id: key }).forEach(function (p) { have[p.platform] = true; });
      return enabledPlatforms_().filter(function (p) { return !have[p]; }).map(function (p) {
        return dbInsert_('PUBLISHING', { episode_id: key, platform: p, status: 'DRAFT' });
      });
    });
    if (created.length) {
      logActivity_('createPublicationsForEpisode', 'EPISODE', key,
        'Created ' + created.length + ' platform record(s): ' + created.map(function (c) { return c.platform; }).join(', ') + '.', 'SUCCESS');
    }
    return respond_(created, created.length ? created.length + ' platform record(s) created.' : 'All enabled platforms already have a record.');
  });
}

/**
 * Updates a publication. episode_id and platform cannot change.
 * @param {string} id publication_id
 * @param {Object} data
 */
function updatePublication(id, data) {
  return apiCall_('updatePublication', function () {
    var key = requireId_(id, 'publication_id');
    var patch = pickFields_(data, PUBLICATION_EDIT_FIELDS_);
    if (!Object.keys(patch).length) throw new ValidationError('Nothing to update.');
    var res = withLock_(function () {
      var before = dbFindById_('PUBLISHING', key);
      if (!before) throw new ValidationError('Publication "' + key + '" not found.');
      var merged = shallowCopy_(before);
      Object.keys(patch).forEach(function (k) { merged[k] = patch[k]; });
      var rec = normalizeRecord_('PUBLISHING', merged);
      applyPublicationRules_(rec, before);
      var after = dbUpdate_('PUBLISHING', key, rec);
      syncScheduleForPublication_(after);
      return { before: before, after: after };
    });
    var desc = PLATFORM_LABELS[res.after.platform] + ' record updated.';
    if (res.before.status !== res.after.status) desc += ' Status ' + res.before.status + ' → ' + res.after.status + '.';
    logActivity_('updatePublication', 'PUBLICATION', key, desc, 'SUCCESS');
    var moved = res.before.status !== res.after.status || res.before.scheduled_at !== res.after.scheduled_at;
    return respond_(res.after, ('Publication saved. ' + (moved ? ytUnchangedNote_(res.after) : '')).trim());
  });
}

/**
 * Records that a video was published (manually, via the platform's own app).
 * @param {string} id publication_id
 * @param {string} postUrl public URL of the post (http/https)
 */
function markAsPublished(id, postUrl) {
  return apiCall_('markAsPublished', function () {
    var key = requireId_(id, 'publication_id');
    if (isEmpty_(postUrl)) throw new ValidationError('The published post URL is required.');
    var res = withLock_(function () {
      var before = dbFindById_('PUBLISHING', key);
      if (!before) throw new ValidationError('Publication "' + key + '" not found.');
      var merged = shallowCopy_(before);
      merged.status = 'PUBLISHED';
      merged.post_url = postUrl;
      merged.published_at = nowIso_();
      var rec = normalizeRecord_('PUBLISHING', merged);
      applyPublicationRules_(rec, before);
      var saved = dbUpdate_('PUBLISHING', key, rec);
      syncScheduleForPublication_(saved);
      return saved;
    });
    logActivity_('markAsPublished', 'PUBLICATION', key,
      PLATFORM_LABELS[res.platform] + ' marked as published: ' + res.post_url, 'SUCCESS');
    var hostOk = parsePostUrl_(res.platform, res.post_url).hostOk;
    return respond_(res, 'Marked as published.' + (hostOk ? '' : ' Note: the link does not look like a ' + PLATFORM_LABELS[res.platform] + ' URL; check it.'));
  });
}

/**
 * Caption drafts for one episode (generated and edited in CaptionService.gs).
 * @param {string} episodeId
 */
function getCaptions(episodeId) {
  return apiCall_('getCaptions', function () {
    var key = requireId_(episodeId, 'episode_id');
    return dbFindAll_('CAPTIONS', { episode_id: key });
  });
}

/* ============================== Helpers ============================== */

/**
 * Cross-field publication rules. Mutates rec (published_at bookkeeping).
 *   - SCHEDULED needs scheduled_at.
 *   - PUBLISHED needs post_url; published_at is set when first published.
 *   - Leaving PUBLISHED clears published_at.
 *   - URLs must be http(s).
 */
function applyPublicationRules_(rec, before) {
  var errors = [];
  ['video_url', 'cover_url', 'post_url'].forEach(function (f) {
    if (!isEmpty_(rec[f]) && !isHttpUrl_(rec[f])) errors.push(f + ' must start with http:// or https://.');
  });
  Object.keys(PUBLICATION_LIMITS_).forEach(function (f) {
    if (String(rec[f] || '').length > PUBLICATION_LIMITS_[f]) errors.push(f + ' must be at most ' + PUBLICATION_LIMITS_[f] + ' characters.');
  });
  if (rec.status === 'SCHEDULED' && isEmpty_(rec.scheduled_at)) errors.push('A scheduled date and time is required for status SCHEDULED.');
  if (rec.status === 'PUBLISHED' && isEmpty_(rec.post_url)) errors.push('The published post URL is required for status PUBLISHED.');
  if (errors.length) throw new ValidationError(errors.join(' '));

  if (rec.status === 'PUBLISHED') {
    if (isEmpty_(rec.published_at)) rec.published_at = (before && before.published_at) || nowIso_();
    // Phase 3: a published record has no pending error, and the post ID is
    // read from a recognised post URL when it was left empty.
    rec.last_error = '';
    if (isEmpty_(rec.platform_post_id)) rec.platform_post_id = parsePostUrl_(rec.platform, rec.post_url).id;
  } else {
    rec.published_at = '';
  }
}

function isHttpUrl_(s) {
  return /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(String(s).trim());
}

/** @return {string[]} platforms enabled in SETTINGS (all four if unset/invalid). */
function enabledPlatforms_() {
  var v = getSetting_('platforms_enabled', ENUMS.PLATFORM);
  if (!Array.isArray(v)) return ENUMS.PLATFORM.slice();
  var list = v.filter(function (p) { return ENUMS.PLATFORM.indexOf(p) !== -1; });
  return list.length ? list : ENUMS.PLATFORM.slice();
}
