/**
 * PublishingWorkflow.gs — Phase 3: four-platform publishing workflow.
 * -----------------------------------------------------------------------------
 * Public:
 *   suggestPublishingSlots(episodeId, options)  read-only slot proposal
 *   scheduleEpisode(episodeId, plan)            create/update the platform records
 *   reschedulePublication(id, scheduledAt)      move one record (calendar)
 *   markPublicationFailed(id, reason)           FAILED + last_error
 *   retryPublication(id, scheduledAt)           FAILED/CANCELLED -> READY
 *   getPublicationWorkflow(id)                  step-by-step checklist for one record
 *   getPublicationHistory(filters)              filtered history + summary
 *   exportPublicationHistoryCsv(filters)        same rows as CSV text
 *
 * Record keeping only: nothing here posts to a platform. Videos are uploaded
 * and scheduled with each platform's own tool; the result is recorded here.
 * All writes use the Phase 0 data layer under LockService and keep the
 * SCHEDULE mirror in step (syncScheduleForPublication_).
 */

/** Native tool used to upload/schedule on each platform (shown in the workflow). */
var PLATFORM_NATIVE_TOOLS_ = {
  YOUTUBE: { name: 'YouTube Studio', url: 'https://studio.youtube.com/' },
  INSTAGRAM: { name: 'Meta Business Suite', url: 'https://business.facebook.com/latest/content_calendar' },
  TIKTOK: { name: 'TikTok Studio', url: 'https://www.tiktok.com/tiktokstudio/upload' },
  FACEBOOK: { name: 'Meta Business Suite', url: 'https://business.facebook.com/latest/content_calendar' }
};

/** Hosts accepted for a post URL, and patterns that extract the post ID. */
var POST_URL_RULES_ = {
  YOUTUBE: { hosts: ['youtube.com', 'youtu.be'],
    ids: [/\/shorts\/([A-Za-z0-9_-]{6,})/, /[?&]v=([A-Za-z0-9_-]{6,})/, /youtu\.be\/([A-Za-z0-9_-]{6,})/] },
  INSTAGRAM: { hosts: ['instagram.com'], ids: [/\/(?:reel|reels|p)\/([A-Za-z0-9_-]+)/] },
  TIKTOK: { hosts: ['tiktok.com'], ids: [/\/video\/(\d+)/] },
  FACEBOOK: { hosts: ['facebook.com', 'fb.watch'],
    ids: [/\/reel\/(\d+)/, /\/videos\/(?:[^/]+\/)?(\d+)/, /[?&]v=(\d+)/] }
};

var DAY_CODES_ = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
var HISTORY_STATUSES_ = ['PUBLISHED', 'FAILED', 'CANCELLED'];
var FAIL_REASON_MAX_ = 500;
var SLOT_SEARCH_DAYS_ = 60;

/* ============================== Public API ============================== */

/**
 * Proposes one publishing day for an episode: the next preferred day
 * (publishing_days, publishing_time) that has no other episode scheduled and
 * keeps the week within publishing_target_per_week. Writes nothing.
 * @param {string} episodeId
 * @param {Object=} options { from: 'yyyy-MM-dd' } first day to consider (default tomorrow)
 */
function suggestPublishingSlots(episodeId, options) {
  return apiCall_('suggestPublishingSlots', function () {
    var key = requireId_(episodeId, 'episode_id');
    var ep = dbFindById_('EPISODES', key);
    if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
    if (ep.status === 'REJECTED') throw new ValidationError('Episode #' + ep.episode_number + ' is REJECTED; it cannot be scheduled.');
    var opts = options || {};
    var today = toDateKey_(new Date());
    var from = addDaysKey_(today, 1);
    if (!isEmpty_(opts.from)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(opts.from)) || !parseDate_(opts.from)) throw new ValidationError('"from" must be a date (yyyy-MM-dd).');
      from = String(opts.from) < today ? today : String(opts.from);
    }
    var pubs = dbFindAll_('PUBLISHING');
    var pick = pickPublishingDay_(key, from, pubs);
    var time = publishingTime_();
    var mine = {};
    pubs.forEach(function (p) { if (p.episode_id === key) mine[p.platform] = p; });
    var slots = enabledPlatforms_().map(function (platform) {
      var p = mine[platform];
      var slot = { platform: platform, label: PLATFORM_LABELS[platform], publication_id: p ? p.publication_id : '',
        status: p ? p.status : '', current: p ? p.scheduled_at : '', scheduled_at: pick.date + 'T' + time + ':00' + CONFIG.TZ_OFFSET };
      slot.action = !p ? 'create' : (p.status === 'PUBLISHED' ? 'skip' : 'update');
      return slot;
    });
    return { episode_id: key, episode_number: ep.episode_number, title: ep.title, date: pick.date, time: time,
      slots: slots, notes: pick.notes, preferredDays: preferredDays_() };
  });
}

/**
 * Creates or updates the episode's platform records with the given dates.
 * PUBLISHED records are never changed. Status stays as it is unless
 * plan.markScheduled is true (= already scheduled in the platform's tool).
 * A CANCELLED record that gets a new date returns to DRAFT.
 * @param {string} episodeId
 * @param {Object} plan { slots: [{platform, scheduled_at}], markScheduled: boolean }
 */
function scheduleEpisode(episodeId, plan) {
  return apiCall_('scheduleEpisode', function () {
    var key = requireId_(episodeId, 'episode_id');
    if (!plan || !Array.isArray(plan.slots) || !plan.slots.length) throw new ValidationError('Choose at least one platform to schedule.');
    var markScheduled = plan.markScheduled === true;
    var seen = {};
    var slots = plan.slots.map(function (s) {
      var platform = String(s && s.platform || '').toUpperCase();
      if (ENUMS.PLATFORM.indexOf(platform) === -1) throw new ValidationError('Unknown platform "' + (s && s.platform) + '".');
      if (seen[platform]) throw new ValidationError(PLATFORM_LABELS[platform] + ' appears twice.');
      seen[platform] = true;
      return { platform: platform, scheduled_at: requireFutureIso_(s.scheduled_at, PLATFORM_LABELS[platform]) };
    });
    var res = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      if (ep.status === 'REJECTED') throw new ValidationError('Episode #' + ep.episode_number + ' is REJECTED; it cannot be scheduled.');
      var all = dbFindAll_('PUBLISHING');
      var mine = {};
      all.forEach(function (p) { if (p.episode_id === key) mine[p.platform] = p; });
      var out = { created: [], updated: [], skipped: [], warnings: [] };
      slots.forEach(function (s) {
        var before = mine[s.platform];
        if (before && before.status === 'PUBLISHED') { out.skipped.push(s.platform); return; }
        var rec;
        if (before) {
          rec = shallowCopy_(before);
          rec.scheduled_at = s.scheduled_at;
          if (markScheduled) rec.status = 'SCHEDULED';
          else if (rec.status === 'CANCELLED') rec.status = 'DRAFT';
          rec = normalizeRecord_('PUBLISHING', rec);
          applyPublicationRules_(rec, before);
          var after = dbUpdate_('PUBLISHING', before.publication_id, rec);
          syncScheduleForPublication_(after);
          out.updated.push(after);
        } else {
          rec = normalizeRecord_('PUBLISHING', { episode_id: key, platform: s.platform, scheduled_at: s.scheduled_at,
            status: markScheduled ? 'SCHEDULED' : 'DRAFT' });
          applyPublicationRules_(rec, null);
          var saved = dbInsert_('PUBLISHING', rec);
          syncScheduleForPublication_(saved);
          out.created.push(saved);
        }
        out.warnings = out.warnings.concat(scheduleConflicts_(key, s.platform, s.scheduled_at, all));
      });
      out.ep = ep;
      return out;
    });
    var n = res.created.length + res.updated.length;
    logActivity_('scheduleEpisode', 'EPISODE', key, 'Scheduled ' + n + ' platform record(s) for episode #' + res.ep.episode_number +
      ' (' + res.created.length + ' created, ' + res.updated.length + ' updated, ' + res.skipped.length + ' already published).', 'SUCCESS');
    var msg = n + ' platform record(s) scheduled.';
    if (res.skipped.length) msg += ' Already published, not changed: ' + res.skipped.map(function (p) { return PLATFORM_LABELS[p]; }).join(', ') + '.';
    if (res.warnings.length) msg += ' ' + res.warnings.length + ' conflict warning(s).';
    delete res.ep;
    return respond_(res, msg);
  });
}

/**
 * Moves one record to a new date and time (used by the calendar).
 * PUBLISHED records cannot move; a CANCELLED record returns to DRAFT.
 */
function reschedulePublication(id, scheduledAt) {
  return apiCall_('reschedulePublication', function () {
    var key = requireId_(id, 'publication_id');
    var when = requireFutureIso_(scheduledAt, 'The new date');
    var res = withLock_(function () {
      var before = dbFindById_('PUBLISHING', key);
      if (!before) throw new ValidationError('Publication "' + key + '" not found.');
      if (before.status === 'PUBLISHED') throw new ValidationError('This record is already published; its date cannot change.');
      var rec = shallowCopy_(before);
      rec.scheduled_at = when;
      if (rec.status === 'CANCELLED') rec.status = 'DRAFT';
      rec = normalizeRecord_('PUBLISHING', rec);
      applyPublicationRules_(rec, before);
      var after = dbUpdate_('PUBLISHING', key, rec);
      syncScheduleForPublication_(after);
      return { before: before, after: after, warnings: scheduleConflicts_(after.episode_id, after.platform, when, dbFindAll_('PUBLISHING')) };
    });
    logActivity_('reschedulePublication', 'PUBLICATION', key, PLATFORM_LABELS[res.after.platform] + ' moved from ' +
      (res.before.scheduled_at || '(no date)') + ' to ' + res.after.scheduled_at + '.', 'SUCCESS');
    var out = shallowCopy_(res.after);
    out.warnings = res.warnings;
    return respond_(out, 'Moved to ' + res.after.scheduled_at.slice(0, 16).replace('T', ' ') + ' WIB.' +
      (res.warnings.length ? ' ' + res.warnings.join(' ') : ''));
  });
}

/**
 * Records that publishing failed on the platform (for example, the upload
 * was rejected). The reason is kept in last_error.
 */
function markPublicationFailed(id, reason) {
  return apiCall_('markPublicationFailed', function () {
    var key = requireId_(id, 'publication_id');
    var why = String(reason === null || reason === undefined ? '' : reason).trim();
    if (!why) throw new ValidationError('Describe what went wrong.');
    if (why.length > FAIL_REASON_MAX_) throw new ValidationError('The reason must be at most ' + FAIL_REASON_MAX_ + ' characters.');
    var saved = withLock_(function () {
      var before = dbFindById_('PUBLISHING', key);
      if (!before) throw new ValidationError('Publication "' + key + '" not found.');
      if (before.status === 'PUBLISHED') throw new ValidationError('This record is already published.');
      var rec = shallowCopy_(before);
      rec.status = 'FAILED';
      rec.last_error = why;
      rec = normalizeRecord_('PUBLISHING', rec);
      applyPublicationRules_(rec, before);
      var after = dbUpdate_('PUBLISHING', key, rec);
      syncScheduleForPublication_(after);
      return after;
    });
    logActivity_('markPublicationFailed', 'PUBLICATION', key, PLATFORM_LABELS[saved.platform] + ' marked FAILED.', 'FAILURE', why);
    return respond_(saved, 'Marked as failed.');
  });
}

/**
 * Brings a FAILED or CANCELLED record back to READY, clears last_error and
 * optionally sets a new date (must be in the future).
 */
function retryPublication(id, scheduledAt) {
  return apiCall_('retryPublication', function () {
    var key = requireId_(id, 'publication_id');
    var when = isEmpty_(scheduledAt) ? '' : requireFutureIso_(scheduledAt, 'The new date');
    var saved = withLock_(function () {
      var before = dbFindById_('PUBLISHING', key);
      if (!before) throw new ValidationError('Publication "' + key + '" not found.');
      if (before.status !== 'FAILED' && before.status !== 'CANCELLED') throw new ValidationError('Only FAILED or CANCELLED records can be retried (this one is ' + before.status + ').');
      var rec = shallowCopy_(before);
      rec.status = 'READY';
      rec.last_error = '';
      if (when) rec.scheduled_at = when;
      else if (rec.scheduled_at && parseDate_(rec.scheduled_at) && parseDate_(rec.scheduled_at).getTime() < Date.now()) rec.scheduled_at = '';
      rec = normalizeRecord_('PUBLISHING', rec);
      applyPublicationRules_(rec, before);
      var after = dbUpdate_('PUBLISHING', key, rec);
      syncScheduleForPublication_(after);
      return after;
    });
    logActivity_('retryPublication', 'PUBLICATION', key, PLATFORM_LABELS[saved.platform] + ' back to READY' +
      (saved.scheduled_at ? ' for ' + saved.scheduled_at : ' (no date)') + '.', 'SUCCESS');
    return respond_(saved, 'Back to READY' + (saved.scheduled_at ? '.' : '; choose a new date.'));
  });
}

/**
 * Step-by-step publishing checklist for one record, derived from the data
 * (nothing is stored). Also returns the text to paste into the platform.
 */
function getPublicationWorkflow(id) {
  return apiCall_('getPublicationWorkflow', function () {
    var key = requireId_(id, 'publication_id');
    var pub = dbFindById_('PUBLISHING', key);
    if (!pub) throw new ValidationError('Publication "' + key + '" not found.');
    var ep = dbFindById_('EPISODES', pub.episode_id);
    if (!ep) throw new ValidationError('The episode of this record no longer exists.');
    var ctx = readinessContext_();
    var drive = driveReportFor_(ep, ctx);
    var chk = (pub.status === 'PUBLISHED' || pub.status === 'CANCELLED') ? { issues: [], warnings: [] } : publicationChecks_(pub, ep, ctx);
    var tool = PLATFORM_NATIVE_TOOLS_[pub.platform];
    var hasCaption = !!String(pub.caption || '').trim();
    var hasVideo = !!pub.video_url || !!drive.files.video;
    var hasCover = !!pub.cover_url || !!drive.files.cover;
    var published = pub.status === 'PUBLISHED';
    var inTool = pub.status === 'SCHEDULED' || published;
    var steps = [
      { id: 'caption', label: 'Caption written', done: hasCaption,
        hint: hasCaption ? '' : (ctx.captions[ep.episode_id + '|' + pub.platform] ? 'Copy the caption draft into the record.' : 'Generate captions or write one.') },
      { id: 'hashtags', label: 'Hashtags added', done: !!String(pub.hashtags || '').trim(), optional: true },
      { id: 'video', label: 'Final video available', done: hasVideo,
        hint: pub.video_url ? '' : (drive.files.video ? 'Found in 05_Render: ' + drive.files.video.name : 'Put the render in 05_Render or add a video URL.') },
      { id: 'cover', label: 'Cover available', done: hasCover, optional: true,
        hint: pub.cover_url ? '' : (drive.files.cover ? 'Found in 06_Cover: ' + drive.files.cover.name : 'Put an image in 06_Cover or add a cover URL.') },
      { id: 'date', label: 'Date and time chosen', done: !!pub.scheduled_at },
      { id: 'native', label: 'Uploaded and scheduled in ' + tool.name, done: inTool,
        hint: inTool ? '' : 'Upload there, schedule it for the same time, then set the status to SCHEDULED.' },
      { id: 'published', label: 'Post URL recorded', done: published, hint: published ? '' : 'After it goes live, paste the post URL and mark as published.' }
    ];
    var required = steps.filter(function (s) { return !s.optional; });
    var nextStep = steps.filter(function (s) { return !s.done && !s.optional; })[0] || null;
    return {
      publication_id: key, platform: pub.platform, label: PLATFORM_LABELS[pub.platform], status: pub.status,
      episode_id: ep.episode_id, episode_number: ep.episode_number, title: ep.title,
      scheduled_at: pub.scheduled_at, post_url: pub.post_url, last_error: pub.last_error,
      tool: tool, driveFolderUrl: drive.folderUrl,
      video: pub.video_url || (drive.files.video ? drive.files.video.url || '' : ''),
      steps: steps, nextStep: nextStep ? nextStep.id : '',
      progress: Math.round(100 * required.filter(function (s) { return s.done; }).length / required.length),
      copyText: [String(pub.caption || '').trim(), String(pub.hashtags || '').trim()].filter(Boolean).join('\n\n'),
      issues: chk.issues, warnings: chk.warnings
    };
  });
}

/**
 * Publication history.
 * @param {Object=} filters { from, to: 'yyyy-MM-dd'; platform; episode_id;
 *   statuses: subset of PUBLISHED/FAILED/CANCELLED (default ['PUBLISHED']) }
 * Dates filter on published_at for PUBLISHED, otherwise on scheduled_at.
 */
function getPublicationHistory(filters) {
  return apiCall_('getPublicationHistory', function () {
    return publicationHistory_(filters);
  });
}

/** Same rows as getPublicationHistory, as CSV text (UTF-8, comma, quoted). */
function exportPublicationHistoryCsv(filters) {
  return apiCall_('exportPublicationHistoryCsv', function () {
    var h = publicationHistory_(filters);
    var header = ['episode_number', 'episode_title', 'platform', 'status', 'scheduled_at', 'published_at', 'post_url', 'platform_post_id', 'last_error'];
    var lines = [header.join(',')].concat(h.rows.map(function (r) {
      return [r.episode_number, r.episode_title, r.platform, r.status, r.scheduled_at, r.published_at, r.post_url, r.platform_post_id, r.last_error]
        .map(csvCell_).join(',');
    }));
    var stamp = toDateKey_(new Date());
    return { filename: 'sciplora_publication_history_' + stamp + '.csv', csv: lines.join('\r\n'), rows: h.rows.length };
  });
}

/* ============================== Helpers ============================== */

function publicationHistory_(filters) {
  var f = filters || {};
  var statuses = Array.isArray(f.statuses) && f.statuses.length ? f.statuses.map(function (s) { return String(s).toUpperCase(); }) : ['PUBLISHED'];
  statuses.forEach(function (s) {
    if (HISTORY_STATUSES_.indexOf(s) === -1) throw new ValidationError('History status must be one of ' + HISTORY_STATUSES_.join(', ') + '.');
  });
  ['from', 'to'].forEach(function (k) {
    if (!isEmpty_(f[k]) && !(/^\d{4}-\d{2}-\d{2}$/.test(String(f[k])) && parseDate_(f[k]))) throw new ValidationError('"' + k + '" must be a date (yyyy-MM-dd).');
  });
  if (!isEmpty_(f.from) && !isEmpty_(f.to) && String(f.from) > String(f.to)) throw new ValidationError('"from" is after "to".');
  var platform = isEmpty_(f.platform) ? '' : String(f.platform).toUpperCase();
  if (platform && ENUMS.PLATFORM.indexOf(platform) === -1) throw new ValidationError('Unknown platform "' + f.platform + '".');
  var episodes = {};
  dbFindAll_('EPISODES').forEach(function (e) { episodes[e.episode_id] = e; });
  var rows = dbFindAll_('PUBLISHING').filter(function (p) {
    if (statuses.indexOf(p.status) === -1) return false;
    if (platform && p.platform !== platform) return false;
    if (!isEmpty_(f.episode_id) && p.episode_id !== f.episode_id) return false;
    var day = String((p.status === 'PUBLISHED' ? p.published_at : p.scheduled_at) || '').slice(0, 10);
    if (!isEmpty_(f.from) && (!day || day < f.from)) return false;
    if (!isEmpty_(f.to) && (!day || day > f.to)) return false;
    return true;
  }).map(function (p) {
    var ep = episodes[p.episode_id];
    var r = shallowCopy_(p);
    r.episode_number = ep ? ep.episode_number : '';
    r.episode_title = ep ? ep.title : '(deleted episode)';
    r.date = (p.status === 'PUBLISHED' ? p.published_at : p.scheduled_at) || '';
    return r;
  });
  rows.sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
  var byPlatform = {}, byMonth = {};
  ENUMS.PLATFORM.forEach(function (p) { byPlatform[p] = 0; });
  rows.forEach(function (r) {
    byPlatform[r.platform]++;
    var m = r.date ? r.date.slice(0, 7) : '(no date)';
    byMonth[m] = (byMonth[m] || 0) + 1;
  });
  return { rows: rows, total: rows.length, byPlatform: byPlatform, byMonth: byMonth,
    episodes: Object.keys(rows.reduce(function (o, r) { o[r.episode_id] = 1; return o; }, {})).length };
}

/** CSV cell: quoted, with a leading quote mark against spreadsheet formula injection. */
function csvCell_(v) {
  var s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

/**
 * Parses a post URL for a platform.
 * @return {{hostOk: boolean, id: string}}
 */
function parsePostUrl_(platform, url) {
  var rule = POST_URL_RULES_[platform];
  var m = String(url || '').trim().match(/^https?:\/\/([^/?#]+)(.*)$/i);
  if (!rule || !m) return { hostOk: false, id: '' };
  var host = m[1].toLowerCase().replace(/:\d+$/, '');
  var hostOk = rule.hosts.some(function (h) { return host === h || host.slice(-(h.length + 1)) === '.' + h; });
  var id = '';
  if (hostOk) {
    for (var i = 0; i < rule.ids.length && !id; i++) {
      var x = String(url).match(rule.ids[i]);
      if (x) id = x[1];
    }
  }
  return { hostOk: hostOk, id: id };
}

/** Validates a date-time string that must be in the future; returns ISO (+07:00). */
function requireFutureIso_(value, label) {
  if (isEmpty_(value)) throw new ValidationError(label + ': choose a date and time.');
  var d = parseDate_(value);
  if (!d) throw new ValidationError(label + ': "' + value + '" is not a valid date and time.');
  if (d.getTime() < Date.now() - 60000) throw new ValidationError(label + ' is in the past.');
  return toIso_(d);
}

function addDaysKey_(key, n) {
  var d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function dayCode_(key) {
  return DAY_CODES_[new Date(key + 'T00:00:00Z').getUTCDay()];
}

/** Monday of the week that contains key. */
function weekStart_(key) {
  var dow = new Date(key + 'T00:00:00Z').getUTCDay();
  return addDaysKey_(key, -((dow + 6) % 7));
}

function preferredDays_() {
  var v = getSetting_('publishing_days', ['MON', 'WED', 'FRI']);
  var list = Array.isArray(v) ? v.map(function (x) { return String(x).toUpperCase(); }).filter(function (x) { return DAY_CODES_.indexOf(x) !== -1; }) : [];
  return list.length ? list : DAY_CODES_.slice();
}

function publishingTime_() {
  var t = String(getSetting_('publishing_time', '17:00') || '');
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : '17:00';
}

/**
 * Picks the first preferred day from `from` with no other episode scheduled
 * that day and the week still under the weekly target.
 */
function pickPublishingDay_(episodeId, from, pubs) {
  var days = preferredDays_();
  var target = Number(getSetting_('publishing_target_per_week', 3)) || 0;
  var busy = {}, weekEpisodes = {};
  pubs.forEach(function (p) {
    if (p.episode_id === episodeId || !p.scheduled_at || p.status === 'CANCELLED') return;
    var day = String(p.scheduled_at).slice(0, 10);
    busy[day] = true;
    var w = weekStart_(day);
    (weekEpisodes[w] = weekEpisodes[w] || {})[p.episode_id] = true;
  });
  var notes = [], fallback = '';
  for (var i = 0; i < SLOT_SEARCH_DAYS_; i++) {
    var key = addDaysKey_(from, i);
    if (days.indexOf(dayCode_(key)) === -1) continue;
    if (!fallback) fallback = key;
    if (busy[key]) continue;
    var count = Object.keys(weekEpisodes[weekStart_(key)] || {}).length;
    if (target > 0 && count >= target) continue;
    if (key !== fallback) notes.push('Earlier preferred days are taken or the week is full; next free day chosen.');
    return { date: key, notes: notes };
  }
  notes.push('No free preferred day in the next ' + SLOT_SEARCH_DAYS_ + ' days; the first preferred day is proposed. Check the calendar.');
  return { date: fallback || from, notes: notes };
}

/** Warnings when another episode uses the same platform on the same day. */
function scheduleConflicts_(episodeId, platform, scheduledAt, pubs) {
  var day = String(scheduledAt).slice(0, 10);
  var clashes = pubs.filter(function (p) {
    return p.episode_id !== episodeId && p.platform === platform && p.status !== 'CANCELLED' &&
      p.scheduled_at && String(p.scheduled_at).slice(0, 10) === day;
  });
  var note = ytUnchangedNote_(pubs.filter(function (p) { return p.episode_id === episodeId && p.platform === platform; })[0]);
  return (clashes.length ? [PLATFORM_LABELS[platform] + ' already has ' + clashes.length + ' other episode(s) on ' + day + '.'] : []).concat(note ? [note] : []);
}
