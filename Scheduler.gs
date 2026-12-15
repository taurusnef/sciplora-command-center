/**
 * Scheduler.gs — automation jobs and triggers (Phase 2).
 * -----------------------------------------------------------------------------
 * Public:
 *   runDailyJobs()           AUTO-04 daily publishing reminder (trigger handler)
 *   previewDailyReminder()   same checks, sends nothing, changes nothing
 *   validateReadyToPublish() AUTO-05 readiness report (Drive + records)
 *   setupTriggers(), removeTriggers(), getAutomationStatus()
 *
 * SCHEDULE sheet: every publication with a date gets a mirror row in
 * SCHEDULE (syncScheduleForPublication_). The reminder uses its
 * notification_sent flag so the same publication is never announced twice.
 *
 * Triggers are never installed automatically: the owner runs setupTriggers()
 * (editor or Settings page). Only handlers listed in TRIGGER_HANDLERS are
 * created or removed. The Monday report (AUTO-07) handler is runWeeklyReport (WeeklyReport.gs).
 */

var OPEN_PUBLICATION_STATUSES_ = ['DRAFT', 'READY', 'SCHEDULED', 'FAILED'];

/* ============================== Public API ============================== */

/**
 * AUTO-04. Runs every morning from the time-driven trigger (and from the
 * dashboard's "Send today's reminder" button):
 *   1. syncs SCHEDULE with the publication records,
 *   2. finds publications scheduled for today (and overdue ones),
 *   3. checks video, caption and record completeness for each,
 *   4. emails the notification recipient when there is something new,
 *   5. marks the announced SCHEDULE rows (notification_sent = TRUE),
 *   6. Phase 5: updates episodes and numbers from the connected YouTube channel.
 * Nothing is emailed when nothing new is scheduled today.
 */
function runDailyJobs() {
  return apiCall_('runDailyJobs', function () {
    var res = dailyReminder_(true);
    // Phase 5: the reminder is already sent, so a YouTube problem cannot stop it.
    try {
      res.youtube = ytRefresh_(YT_BATCH_, []);
    } catch (e) {
      res.youtube = null;
      logActivity_('refreshYouTube', 'SYSTEM', '', 'Daily YouTube update failed', 'FAILURE', (e && e.message) || String(e));
    }
    return respond_(res, res.emailed ? 'Reminder sent for ' + res.newCount + ' publication(s).' : res.reason);
  });
}

/** What today's reminder would contain. Sends nothing and writes nothing. */
function previewDailyReminder() {
  return apiCall_('previewDailyReminder', function () {
    var res = dailyReminder_(false);
    return respond_(res, res.reason);
  });
}

/**
 * AUTO-05. Readiness report: Drive folder and files, platform records,
 * captions, video and cover links. Read-only.
 * @param {string=} episodeId one episode; omitted = every episode that is
 *        READY TO PUBLISH or has an open publication in the next 7 days
 */
function validateReadyToPublish(episodeId) {
  return apiCall_('validateReadyToPublish', function () {
    var ctx = readinessContext_();
    var targets;
    if (episodeId !== undefined && episodeId !== null && episodeId !== '') {
      var key = requireId_(episodeId, 'episode_id');
      var ep = ctx.episodes[key];
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      targets = [ep];
    } else {
      var limit = toIso_(new Date(Date.now() + 7 * 86400000));
      var wanted = {};
      ctx.publications.forEach(function (p) {
        if (OPEN_PUBLICATION_STATUSES_.indexOf(p.status) !== -1 && p.scheduled_at && p.scheduled_at <= limit) wanted[p.episode_id] = true;
      });
      targets = Object.keys(ctx.episodes).map(function (k) { return ctx.episodes[k]; })
        .filter(function (e) { return e.status === 'READY TO PUBLISH' || wanted[e.episode_id]; })
        .sort(function (a, b) { return (Number(a.episode_number) || 0) - (Number(b.episode_number) || 0); });
    }
    var reports = targets.map(function (e) { return episodeReadiness_(e, ctx); });
    var ready = reports.filter(function (r) { return r.ready; }).length;
    return respond_({ checkedAt: nowIso_(), episodes: reports, readyCount: ready, blockedCount: reports.length - ready },
      reports.length ? ready + ' of ' + reports.length + ' episode(s) ready to publish.' : 'No episodes to check.');
  });
}

/**
 * Installs SciPlora triggers (Jakarta time). Idempotent: an existing trigger
 * of the same kind is replaced, so there is never more than one of each.
 * Other triggers are not touched.
 * @param {string=} which 'daily' (reminder at daily_job_hour), 'weekly'
 *   (Monday report at weekly_report_hour) or empty for both (Phase 4).
 */
function setupTriggers(which) {
  var response = apiCall_('setupTriggers', function () {
    getDatabase_(); // refuse before setupDatabase()
    var kind = triggerKind_(which);
    var parts = [];
    if (kind !== 'weekly') {
      var hour = installDailyTrigger_();
      logActivity_('setupTriggers', 'SYSTEM', TRIGGER_HANDLERS.DAILY, 'Daily reminder trigger installed for ' + pad2_(hour) + ':00 WIB.', 'SUCCESS');
      parts.push('Daily reminder scheduled every day around ' + pad2_(hour) + ':00 WIB.');
    }
    if (kind !== 'daily') {
      var wh = installWeeklyTrigger_();
      logActivity_('setupTriggers', 'SYSTEM', TRIGGER_HANDLERS.WEEKLY, 'Weekly report trigger installed for Monday ' + pad2_(wh) + ':00 WIB.', 'SUCCESS');
      parts.push('Weekly report scheduled every Monday around ' + pad2_(wh) + ':00 WIB.');
    }
    return respond_(automationStatus_(), parts.join(' '));
  });
  console.log(JSON.stringify(response, null, 2));
  return response;
}

/**
 * Removes SciPlora triggers (only handlers in TRIGGER_HANDLERS).
 * @param {string=} which 'daily', 'weekly' or empty for all.
 */
function removeTriggers(which) {
  var response = apiCall_('removeTriggers', function () {
    var kind = triggerKind_(which);
    var removed = withLock_(function () { return removeOwnTriggers_(kind); });
    logActivity_('removeTriggers', 'SYSTEM', '', removed + ' trigger(s) removed.', 'SUCCESS');
    return respond_(automationStatus_(), removed ? removed + ' trigger(s) removed.' : 'No SciPlora triggers were installed.');
  });
  console.log(JSON.stringify(response, null, 2));
  return response;
}

/** Trigger, last-run and mail-quota status for the Settings page. */
function getAutomationStatus() {
  return apiCall_('getAutomationStatus', function () {
    getDatabase_();
    return automationStatus_();
  });
}

/* ============================== Triggers ============================== */

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

/** Our triggers (handler listed in TRIGGER_HANDLERS). */
function ownTriggers_() {
  var handlers = Object.keys(TRIGGER_HANDLERS).map(function (k) { return TRIGGER_HANDLERS[k]; });
  return ScriptApp.getProjectTriggers().filter(function (t) { return handlers.indexOf(t.getHandlerFunction()) !== -1; });
}

/** 'daily' | 'weekly' | 'all' from a setupTriggers/removeTriggers argument. */
function triggerKind_(which) {
  if (which === undefined || which === null || which === '' || which === 'all' || typeof which === 'object') return 'all';
  if (which === 'daily' || which === 'weekly') return which;
  throw new ValidationError('Use "daily", "weekly" or nothing (both).');
}

function removeOwnTriggers_(kind) {
  var handler = kind === 'daily' ? TRIGGER_HANDLERS.DAILY : (kind === 'weekly' ? TRIGGER_HANDLERS.WEEKLY : '');
  var list = ownTriggers_().filter(function (t) { return !handler || t.getHandlerFunction() === handler; });
  list.forEach(function (t) { ScriptApp.deleteTrigger(t); });
  return list.length;
}

/** Replaces the daily trigger. @return {number} the hour used */
function installDailyTrigger_() {
  return withLock_(function () {
    var hour = Number(getSetting_('daily_job_hour', '7'));
    if (!isFinite(hour) || hour < 0 || hour > 23 || Math.floor(hour) !== hour) hour = 7;
    ownTriggers_().filter(function (t) { return t.getHandlerFunction() === TRIGGER_HANDLERS.DAILY; })
      .forEach(function (t) { ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger(TRIGGER_HANDLERS.DAILY).timeBased().atHour(hour).everyDays(1)
      .inTimezone(CONFIG.TIMEZONE).create();
    return hour;
  });
}

/** Replaces the Monday report trigger. @return {number} the hour used */
function installWeeklyTrigger_() {
  return withLock_(function () {
    var hour = Number(getSetting_('weekly_report_hour', '8'));
    if (!isFinite(hour) || hour < 0 || hour > 23 || Math.floor(hour) !== hour) hour = 8;
    ownTriggers_().filter(function (t) { return t.getHandlerFunction() === TRIGGER_HANDLERS.WEEKLY; })
      .forEach(function (t) { ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger(TRIGGER_HANDLERS.WEEKLY).timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(hour)
      .inTimezone(CONFIG.TIMEZONE).create();
    return hour;
  });
}

/** Called after weekly_report_hour changes: moves the trigger if one is installed. */
function reinstallWeeklyTriggerIfPresent_() {
  var has = ownTriggers_().some(function (t) { return t.getHandlerFunction() === TRIGGER_HANDLERS.WEEKLY; });
  if (!has) return false;
  installWeeklyTrigger_();
  return true;
}

/** Called after daily_job_hour changes: moves the trigger if one is installed. */
function reinstallDailyTriggerIfPresent_() {
  var has = ownTriggers_().some(function (t) { return t.getHandlerFunction() === TRIGGER_HANDLERS.DAILY; });
  if (!has) return false;
  installDailyTrigger_();
  return true;
}

function automationStatus_() {
  var triggers = ownTriggers_().map(function (t) { return { handler: t.getHandlerFunction(), id: t.getUniqueId() }; });
  var last = null;
  var raw = PropertiesService.getScriptProperties().getProperty(PROP_LAST_DAILY_RUN);
  if (raw) { try { last = JSON.parse(raw); } catch (e) { last = null; } }
  var lastWeekly = null;
  try { lastWeekly = JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP_LAST_WEEKLY_REPORT) || 'null'); } catch (e) { lastWeekly = null; }
  var quota = null;
  try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { quota = null; }
  return {
    dailyInstalled: triggers.some(function (t) { return t.handler === TRIGGER_HANDLERS.DAILY; }),
    triggers: triggers,
    dailyHour: Number(getSetting_('daily_job_hour', '7')),
    recipient: notificationRecipient_(),
    mailQuotaRemaining: quota,
    lastDailyRun: last,
    weeklyInstalled: triggers.some(function (t) { return t.handler === TRIGGER_HANDLERS.WEEKLY; }),
    weeklyHour: Number(getSetting_('weekly_report_hour', '8')),
    lastWeeklyReport: lastWeekly
  };
}

/* ============================== SCHEDULE sync ============================== */

function sameInstant_(a, b) {
  var da = parseDate_(a), db = parseDate_(b);
  return !!(da && db && da.getTime() === db.getTime());
}

/**
 * Keeps SCHEDULE in step with one publication. Callers hold the lock.
 *   - open publication with a date → one PENDING row at that date/time
 *   - rescheduled → the row at the old time becomes CANCELLED
 *   - PUBLISHED → the row becomes DONE; CANCELLED → the row becomes CANCELLED
 * Rows already DONE are history and are never changed.
 * @return {{created: number, updated: number}}
 */
function syncScheduleForPublication_(pub) {
  var out = { created: 0, updated: 0 };
  var rows = dbFindAll_('SCHEDULE', { episode_id: pub.episode_id, platform: pub.platform });
  var active = !!pub.scheduled_at && ['DRAFT', 'READY', 'SCHEDULED'].indexOf(pub.status) !== -1;
  var matched = false;
  rows.forEach(function (r) {
    if (r.status === 'DONE') { if (sameInstant_(r.scheduled_at, pub.scheduled_at)) matched = true; return; }
    var target = r.status;
    if (pub.scheduled_at && sameInstant_(r.scheduled_at, pub.scheduled_at)) {
      matched = true;
      if (pub.status === 'PUBLISHED') target = 'DONE';
      else if (pub.status === 'CANCELLED') target = 'CANCELLED';
      else if (r.status === 'CANCELLED' && active) target = r.notification_sent ? 'NOTIFIED' : 'PENDING';
    } else if (r.status === 'PENDING' || r.status === 'NOTIFIED') {
      target = 'CANCELLED'; // rescheduled or date removed
    }
    if (target !== r.status) {
      dbUpdate_('SCHEDULE', r.schedule_id, { status: target });
      out.updated++;
    }
  });
  if (active && !matched) {
    dbInsert_('SCHEDULE', { episode_id: pub.episode_id, platform: pub.platform, scheduled_at: pub.scheduled_at,
      status: 'PENDING', notification_sent: false });
    out.created++;
  }
  return out;
}

/** Syncs every publication (repair pass at the start of the daily job). */
function syncAllSchedules_() {
  return withLock_(function () {
    var total = { created: 0, updated: 0 };
    dbFindAll_('PUBLISHING').forEach(function (p) {
      var r = syncScheduleForPublication_(p);
      total.created += r.created;
      total.updated += r.updated;
    });
    return total;
  });
}

/* ============================== Readiness ============================== */

function readinessContext_() {
  var episodes = {};
  dbFindAll_('EPISODES').forEach(function (e) { episodes[e.episode_id] = e; });
  var production = {};
  dbFindAll_('PRODUCTION').forEach(function (p) { production[p.episode_id] = p; });
  var captions = {};
  dbFindAll_('CAPTIONS').forEach(function (c) { captions[c.episode_id + '|' + c.platform] = c; });
  return { episodes: episodes, production: production, captions: captions,
    publications: dbFindAll_('PUBLISHING'), platforms: enabledPlatforms_(), driveCache: {} };
}

/** Drive report for an episode, computed once per request. */
function driveReportFor_(ep, ctx) {
  if (!ctx.driveCache[ep.episode_id]) ctx.driveCache[ep.episode_id] = inspectEpisodeFolder_(ep);
  return ctx.driveCache[ep.episode_id];
}

/**
 * Checks one publication record (caption, hashtags, date, video, cover).
 * @return {{issues: string[], warnings: string[]}}
 */
function publicationChecks_(pub, ep, ctx) {
  var issues = [], warnings = [];
  var draft = ctx.captions[ep.episode_id + '|' + pub.platform];
  if (!String(pub.caption || '').trim()) {
    if (draft) warnings.push('Caption is only in the draft; copy it into the record ("Use this draft").');
    else issues.push('Caption is missing (generate captions or write one).');
  }
  if (!String(pub.hashtags || '').trim()) warnings.push('No hashtags.');
  if (!pub.scheduled_at) warnings.push('No scheduled date and time.');
  var drive = driveReportFor_(ep, ctx);
  if (pub.video_url) {
    var v = checkLink_(pub.video_url);
    if (!v.ok) issues.push('Video link problem: ' + v.message + '.');
    else if (!v.verified) warnings.push('Video link not verified (' + v.message + ').');
  } else if (drive.files.video) {
    warnings.push('Video URL is empty; rendered file found in Drive (' + drive.files.video.name + ').');
  } else {
    issues.push('No video: video URL is empty and 05_Render has no video file.');
  }
  if (pub.cover_url) {
    var c = checkLink_(pub.cover_url);
    if (!c.ok) issues.push('Cover link problem: ' + c.message + '.');
  } else if (!drive.files.cover) {
    warnings.push('No cover: cover URL is empty and 06_Cover has no image.');
  }
  return { issues: issues, warnings: warnings };
}

/** Full readiness report for one episode. */
function episodeReadiness_(ep, ctx) {
  var drive = driveReportFor_(ep, ctx);
  var issues = drive.issues.slice(), warnings = drive.warnings.slice();
  if (ep.status !== 'READY TO PUBLISH' && ep.status !== 'PUBLISHED') warnings.push('Episode status is ' + ep.status + ' (not READY TO PUBLISH).');
  var prod = ctx.production[ep.episode_id];
  var completion = prod ? Number(prod.completion_percentage) || 0 : 0;
  if (completion < 100) warnings.push('Production checklist is ' + completion + '% complete.');

  var pubs = {};
  ctx.publications.forEach(function (p) { if (p.episode_id === ep.episode_id) pubs[p.platform] = p; });
  var platforms = ctx.platforms.map(function (platform) {
    var p = pubs[platform];
    var row = { platform: platform, label: PLATFORM_LABELS[platform], publication_id: p ? p.publication_id : '',
      status: p ? p.status : '', scheduled_at: p ? p.scheduled_at : '', issues: [], warnings: [] };
    if (!p) row.issues.push('No publication record.');
    else if (p.status === 'PUBLISHED' || p.status === 'CANCELLED') { /* nothing to check */ }
    else {
      var chk = publicationChecks_(p, ep, ctx);
      row.issues = chk.issues;
      row.warnings = chk.warnings;
    }
    return row;
  });
  var blocked = issues.length > 0 || platforms.some(function (r) { return r.issues.length > 0; });
  return {
    episode_id: ep.episode_id, episode_number: ep.episode_number, title: ep.title, status: ep.status,
    completion: completion, driveFolderUrl: drive.folderUrl, drive: { exists: drive.exists, subfolders: drive.subfolders,
      video: drive.files.video ? drive.files.video.name : '', cover: drive.files.cover ? drive.files.cover.name : '' },
    issues: issues, warnings: warnings, platforms: platforms, ready: !blocked
  };
}

/* ============================== Daily reminder ============================== */

/**
 * Builds (and optionally sends) today's reminder.
 * @param {boolean} send true = sync SCHEDULE, email and mark rows; false = preview only
 */
function dailyReminder_(send) {
  getDatabase_(); // clear error before setupDatabase()
  var today = toDateKey_(new Date());
  var synced = send ? syncAllSchedules_() : { created: 0, updated: 0 };
  var ctx = readinessContext_();
  var schedule = dbFindAll_('SCHEDULE');

  var items = [], overdue = [];
  ctx.publications.forEach(function (p) {
    if (!p.scheduled_at || OPEN_PUBLICATION_STATUSES_.indexOf(p.status) === -1) return;
    var day = String(p.scheduled_at).slice(0, 10);
    var ep = ctx.episodes[p.episode_id];
    if (!ep) return;
    var base = { publication_id: p.publication_id, episode_id: ep.episode_id, episode_number: ep.episode_number,
      title: ep.title, platform: p.platform, label: PLATFORM_LABELS[p.platform], status: p.status, scheduled_at: p.scheduled_at };
    if (day === today) {
      var chk = publicationChecks_(p, ep, ctx);
      base.issues = chk.issues;
      base.warnings = chk.warnings;
      var row = schedule.filter(function (s) {
        return s.episode_id === p.episode_id && s.platform === p.platform && sameInstant_(s.scheduled_at, p.scheduled_at);
      })[0];
      base.schedule_id = row ? row.schedule_id : '';
      base.alreadyNotified = !!(row && row.notification_sent === true);
      items.push(base);
    } else if (day < today) {
      overdue.push(base);
    }
  });
  items.sort(function (a, b) { return a.scheduled_at < b.scheduled_at ? -1 : 1; });
  overdue.sort(function (a, b) { return a.scheduled_at < b.scheduled_at ? -1 : 1; });

  var fresh = items.filter(function (i) { return !i.alreadyNotified; });
  var result = { date: today, synced: synced, today: items, overdue: overdue.slice(0, 20), overdueTotal: overdue.length,
    newCount: fresh.length, recipient: notificationRecipient_(), emailed: false, reason: '' };

  if (!items.length) result.reason = 'Nothing is scheduled for today.';
  else if (!fresh.length) result.reason = 'Today\'s publications were already announced.';
  else result.reason = fresh.length + ' publication(s) would be announced.';

  if (send) {
    if (fresh.length) {
      withLock_(function () {
        // Re-read inside the lock so two runs at once cannot both send.
        var current = {};
        dbFindAll_('SCHEDULE').forEach(function (s) { current[s.schedule_id] = s; });
        var pending = fresh.filter(function (i) { return !i.schedule_id || !current[i.schedule_id] || current[i.schedule_id].notification_sent !== true; });
        if (!pending.length) { result.reason = 'Today\'s publications were already announced.'; return; }
        if (!result.recipient) { result.reason = 'No recipient: set notification_email in Settings.'; return; }
        var quota = MailApp.getRemainingDailyQuota();
        if (quota < 1) { result.reason = 'Daily email quota used up; the reminder was not sent.'; return; }
        var mail = buildDailyReminderEmail_(result, items);
        sendMail_(result.recipient, mail.subject, mail.html, mail.text);
        pending.forEach(function (i) {
          if (i.schedule_id && current[i.schedule_id]) {
            dbUpdate_('SCHEDULE', i.schedule_id, { notification_sent: true, status: current[i.schedule_id].status === 'PENDING' ? 'NOTIFIED' : current[i.schedule_id].status });
          }
        });
        result.emailed = true;
        result.newCount = pending.length;
        result.reason = 'Reminder sent for ' + pending.length + ' publication(s).';
      });
    }
    var summary = { at: nowIso_(), emailed: result.emailed, today: items.length, announced: result.emailed ? result.newCount : 0, reason: result.reason };
    PropertiesService.getScriptProperties().setProperty(PROP_LAST_DAILY_RUN, JSON.stringify(summary));
    logActivity_('runDailyJobs', 'SYSTEM', today, result.reason + ' Today: ' + items.length + ', overdue: ' + overdue.length +
      ', schedule rows created ' + synced.created + ', updated ' + synced.updated + '.', 'SUCCESS');
  }
  return result;
}
