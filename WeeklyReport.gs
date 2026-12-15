/**
 * WeeklyReport.gs — Phase 4 (AUTO-07): Monday performance report.
 * -----------------------------------------------------------------------------
 * Public:
 *   runWeeklyReport(options)   trigger handler; emails last week's report once
 *   previewWeeklyReport()      same report, nothing sent or stored
 *
 * The report covers the previous full week (Monday-Sunday, Asia/Jakarta).
 * Gains come from differences between cumulative ANALYTICS snapshots
 * (periodGains_ in AnalyticsInput.gs). Missing data is reported as missing:
 * nothing is estimated, and a comparison is shown only when both weeks have
 * the data.
 */

/**
 * Builds and emails last week's report. A week is emailed only once unless
 * options.force is true (the "Send again" button). Triggers pass an event
 * object, which has no force flag.
 */
function runWeeklyReport(options) {
  var force = !!(options && options.force === true);
  var response = apiCall_('runWeeklyReport', function () {
    var r = weeklyReport_(true, force);
    return respond_(r, r.message);
  });
  console.log(JSON.stringify({ success: response.success, message: response.message }));
  return response;
}

/** Last week's report without sending or storing anything. */
function previewWeeklyReport() {
  return apiCall_('previewWeeklyReport', function () {
    var r = weeklyReport_(false, false);
    return respond_(r, r.message);
  });
}

/* ============================== Report ============================== */

/** The previous full week: {start, end} as yyyy-MM-dd. */
function lastFullWeek_(today) {
  var start = addDaysKey_(weekStart_(today), -7);
  return { start: start, end: addDaysKey_(start, 6) };
}

/**
 * @param {boolean} send email it (once per week unless force)
 * @param {boolean} force send even when this week was already emailed
 */
function weeklyReport_(send, force) {
  getDatabase_(); // clear error before setupDatabase()
  var today = toDateKey_(new Date());
  var week = lastFullWeek_(today);
  var ctx = analyticsContext_();
  var cur = periodGains_(week.start, week.end, ctx, week.start);
  var prev = periodGains_(addDaysKey_(week.start, -7), addDaysKey_(week.end, -7), ctx, addDaysKey_(week.start, -7));

  var published = ctx.publications.filter(function (p) {
    var d = String(p.published_at || '').slice(0, 10);
    return p.status === 'PUBLISHED' && d >= week.start && d <= week.end;
  }).map(function (p) {
    var ep = ctx.episodes[p.episode_id];
    return { platform: p.platform, label: PLATFORM_LABELS[p.platform], episode_number: ep ? ep.episode_number : '',
      title: ep ? ep.title : '(deleted episode)', published_at: p.published_at, post_url: p.post_url };
  }).sort(function (a, b) { return a.published_at < b.published_at ? -1 : 1; });

  var thisWeekStart = addDaysKey_(week.end, 1);
  var upcoming = ctx.publications.filter(function (p) {
    var d = String(p.scheduled_at || '').slice(0, 10);
    return p.scheduled_at && OPEN_PUBLICATION_STATUSES_.indexOf(p.status) !== -1 && d >= thisWeekStart && d <= addDaysKey_(thisWeekStart, 6);
  }).length;

  var target = Number(getSetting_('publishing_target_per_week', 3)) || 0;
  var episodesPublished = Object.keys(published.reduce(function (o, p) { o[p.episode_number] = 1; return o; }, {})).length;

  var notes = [];
  if (!ctx.rows.length) notes.push('No analytics snapshots have been recorded yet. Add them in Analytics (manual entry or CSV import).');
  else if (!cur.pairs) notes.push('No snapshots were recorded last week, so no gains can be calculated.');
  if (cur.incomplete) notes.push(cur.incomplete + ' episode/platform pair(s) have a snapshot last week but none before it, so their weekly gain is unknown and left out.');
  if (cur.totals.views.count && cur.engagementRate === null) notes.push('Engagement rate is not shown: likes, comments and shares were not recorded for every snapshot.');

  var views = cur.totals.views.count ? cur.totals.views.sum : null;
  var prevViews = prev.totals.views.count ? prev.totals.views.sum : null;
  var change = (views !== null && prevViews !== null && prevViews > 0) ? Math.round((views - prevViews) / prevViews * 1000) / 10 : null;

  var report = {
    week: week, generatedAt: nowIso_(), current: cur, previous: { views: prevViews, engagementRate: prev.engagementRate },
    viewsChangePct: change, published: published, episodesPublished: episodesPublished, target: target,
    upcomingThisWeek: upcoming, notes: notes, recipient: notificationRecipient_(),
    alreadySent: false, sent: false, message: ''
  };

  var props = PropertiesService.getScriptProperties();
  var last = null;
  try { last = JSON.parse(props.getProperty(PROP_LAST_WEEKLY_REPORT) || 'null'); } catch (e) { last = null; }
  report.alreadySent = !!(last && last.week === week.start);
  report.email = buildWeeklyReportEmail_(report);

  if (!send) {
    report.message = 'Preview of the week ' + week.start + ' – ' + week.end + (report.alreadySent ? ' (already emailed ' + String(last.sentAt).slice(0, 16).replace('T', ' ') + ').' : '.');
    return report;
  }
  if (report.alreadySent && !force) {
    report.message = 'The report for ' + week.start + ' – ' + week.end + ' was already emailed.';
    return report;
  }
  withLock_(function () {
    // Re-read inside the lock so two runs cannot both send.
    var again = null;
    try { again = JSON.parse(props.getProperty(PROP_LAST_WEEKLY_REPORT) || 'null'); } catch (e) { again = null; }
    if (again && again.week === week.start && !force) { report.alreadySent = true; return; }
    if (!report.recipient) throw new ValidationError('No recipient: set "Notification email" in Settings.');
    if (!MAIL_SENDER_OVERRIDE_) {
      var quota = MailApp.getRemainingDailyQuota();
      if (quota < 1) throw new ValidationError('The daily email quota is used up; the report will be sent on the next run.');
    }
    sendMail_(report.recipient, report.email.subject, report.email.html, report.email.text);
    report.sent = true;
    props.setProperty(PROP_LAST_WEEKLY_REPORT, JSON.stringify({ week: week.start, sentAt: nowIso_(),
      views: views, pairs: cur.pairs, published: published.length }));
  });
  if (!report.sent) {
    report.message = 'The report for ' + week.start + ' – ' + week.end + ' was already emailed.';
    return report;
  }
  logActivity_('runWeeklyReport', 'SYSTEM', '', 'Weekly report for ' + week.start + ' – ' + week.end + ' emailed (' +
    published.length + ' publication(s), ' + cur.pairs + ' pair(s) with data).', 'SUCCESS');
  report.message = 'Weekly report for ' + week.start + ' – ' + week.end + ' sent.';
  return report;
}

/* ============================== Email ============================== */

function fmtInt_(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function buildWeeklyReportEmail_(r) {
  var brand = String(getSetting_('brand_name', 'SciPlora'));
  var cur = r.current;
  var views = cur.totals.views.count ? fmtInt_(cur.totals.views.sum) : 'no data';
  var subject = '[' + brand + '] Weekly report ' + r.week.start + ' – ' + r.week.end + ': ' + r.published.length +
    ' publication(s), views ' + views;
  var url = webAppUrl_();
  var td = 'padding:8px 10px;border-bottom:1px solid #E4F2F2;';
  var metric = function (m) { return m.count ? fmtInt_(m.sum) : '—'; };

  var kpi = function (label, value, sub) {
    return '<td style="padding:12px;background:#E4F2F2;border-radius:12px;text-align:center;width:25%"><div style="font-size:20px;font-weight:700;color:#344746">' +
      escHtml_(value) + '</div><div style="font-size:12px;color:#5F7372">' + escHtml_(label) + (sub ? '<br>' + escHtml_(sub) : '') + '</div></td>';
  };
  var changeText = r.viewsChangePct === null ? 'no comparison' : (r.viewsChangePct >= 0 ? '+' : '') + r.viewsChangePct + '% vs previous week';
  var html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#344746;max-width:640px">' +
    '<h2 style="color:#405B5B;margin:0 0 4px">' + escHtml_(brand) + ' weekly report</h2>' +
    '<p style="margin:0 0 16px;color:#5F7372">Week ' + escHtml_(r.week.start) + ' – ' + escHtml_(r.week.end) + ' (WIB)</p>' +
    '<table role="presentation" style="width:100%;border-spacing:8px;margin:0 -8px 12px"><tr>' +
    kpi('Views gained', views, changeText) +
    kpi('Engagement', cur.engagementRate === null ? '—' : cur.engagementRate + '%', '') +
    kpi('Published', String(r.published.length), r.episodesPublished + ' episode(s), target ' + r.target) +
    kpi('Scheduled this week', String(r.upcomingThisWeek), '') + '</tr></table>';

  html += '<h3 style="color:#405B5B;margin:18px 0 6px">Platforms</h3><table style="width:100%;border-collapse:collapse;font-size:14px">' +
    '<tr><th style="' + td + 'text-align:left">Platform</th><th style="' + td + 'text-align:right">Views</th><th style="' + td + 'text-align:right">Likes</th><th style="' + td + 'text-align:right">Comments</th><th style="' + td + 'text-align:right">Shares</th><th style="' + td + 'text-align:right">Eng.</th></tr>' +
    ENUMS.PLATFORM.map(function (p) {
      var g = cur.platforms[p].gains;
      return '<tr><td style="' + td + '">' + escHtml_(PLATFORM_LABELS[p]) + '</td><td style="' + td + 'text-align:right">' + metric(g.views) +
        '</td><td style="' + td + 'text-align:right">' + metric(g.likes) + '</td><td style="' + td + 'text-align:right">' + metric(g.comments) +
        '</td><td style="' + td + 'text-align:right">' + metric(g.shares) + '</td><td style="' + td + 'text-align:right">' +
        (cur.platforms[p].engagementRate === null ? '—' : cur.platforms[p].engagementRate + '%') + '</td></tr>';
    }).join('') + '</table>';

  html += '<h3 style="color:#405B5B;margin:18px 0 6px">Best episodes (views gained)</h3>' + (cur.topEpisodes.length
    ? '<ol style="margin:0;padding-left:20px">' + cur.topEpisodes.map(function (e) {
      return '<li style="margin:4px 0">#' + escHtml_(e.episode_number) + ' ' + escHtml_(e.title) + ' — <b>' + fmtInt_(e.gains.views.sum) + '</b> views' +
        (e.engagementRate === null ? '' : ', ' + e.engagementRate + '% engagement') + '</li>';
    }).join('') + '</ol>'
    : '<p style="margin:0;color:#5F7372">No view gains recorded for last week.</p>');

  html += '<h3 style="color:#405B5B;margin:18px 0 6px">Published last week</h3>' + (r.published.length
    ? '<ul style="margin:0;padding-left:20px">' + r.published.map(function (p) {
      return '<li style="margin:4px 0">' + escHtml_(p.label) + ' · #' + escHtml_(p.episode_number) + ' ' + escHtml_(p.title) +
        (p.post_url ? ' — <a href="' + escHtml_(p.post_url) + '" style="color:#405B5B">post</a>' : '') + '</li>';
    }).join('') + '</ul>'
    : '<p style="margin:0;color:#5F7372">Nothing was marked as published last week.</p>');

  if (r.notes.length) {
    html += '<h3 style="color:#405B5B;margin:18px 0 6px">About the data</h3><ul style="margin:0;padding-left:20px;color:#5F7372">' +
      r.notes.map(function (n) { return '<li style="margin:4px 0">' + escHtml_(n) + '</li>'; }).join('') + '</ul>';
  }
  html += '<p style="margin:20px 0 0;font-size:12px;color:#5F7372">Gains are differences between the cumulative counters you recorded; nothing is estimated.' +
    (url ? ' <a href="' + escHtml_(url) + '" style="color:#405B5B">Open the dashboard</a>.' : '') + '</p></div>';

  var text = [brand + ' weekly report, ' + r.week.start + ' – ' + r.week.end + ' (WIB)', '',
    'Views gained: ' + views + ' (' + changeText + ')',
    'Engagement: ' + (cur.engagementRate === null ? '—' : cur.engagementRate + '%'),
    'Published: ' + r.published.length + ' (' + r.episodesPublished + ' episode(s), target ' + r.target + ')',
    'Scheduled this week: ' + r.upcomingThisWeek, '', 'Platforms:'].concat(ENUMS.PLATFORM.map(function (p) {
    var g = cur.platforms[p].gains;
    return '- ' + PLATFORM_LABELS[p] + ': views ' + metric(g.views) + ', likes ' + metric(g.likes) + ', comments ' + metric(g.comments) + ', shares ' + metric(g.shares);
  })).concat(['', 'Best episodes:']).concat(cur.topEpisodes.length ? cur.topEpisodes.map(function (e, i) {
    return (i + 1) + '. #' + e.episode_number + ' ' + e.title + ' — ' + fmtInt_(e.gains.views.sum) + ' views';
  }) : ['(none)']).concat(r.notes.length ? [''].concat(r.notes.map(function (n) { return '* ' + n; })) : [])
    .concat(url ? ['', 'Dashboard: ' + url] : []).join('\n');
  return { subject: subject, html: html, text: text };
}
