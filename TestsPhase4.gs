/**
 * TestsPhase4.gs — Phase 4 test suite (analytics entry, CSV import, trends,
 * weekly report).
 * -----------------------------------------------------------------------------
 * runPhase4Tests() is safe to run on the real project:
 *   - data goes to a TEMPORARY spreadsheet (trashed afterwards),
 *   - Drive items go to a TEMPORARY folder (trashed afterwards),
 *   - emails are captured, never sent (MAIL_SENDER_OVERRIDE_),
 *   - no triggers are created,
 *   - the "last weekly report" Script Property is restored afterwards.
 * Locally: node tests/run-tests.js
 */

function runPhase4Tests() {
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
  var tmp = SpreadsheetApp.create('SCIPLORA_TEST_P4_' + stamp);
  var tmpFolder = DriveApp.createFolder('SCIPLORA_TEST_P4_DRIVE_' + stamp);
  var props = PropertiesService.getScriptProperties();
  var prevWeekly = props.getProperty(PROP_LAST_WEEKLY_REPORT);
  var prev = { db: DB_OVERRIDE_, drive: DRIVE_ROOT_OVERRIDE_, mail: MAIL_SENDER_OVERRIDE_ };
  DB_OVERRIDE_ = tmp;
  DRIVE_ROOT_OVERRIDE_ = tmpFolder;
  P4_.mails = [];
  MAIL_SENDER_OVERRIDE_ = function (to, subject, html, text) { P4_.mails.push({ to: to, subject: subject, html: html, text: text }); };
  props.deleteProperty(PROP_LAST_WEEKLY_REPORT);
  var results = [];
  try {
    setupSchema_(tmp);
    seedDefaultSettings_();
    setSetting_('notification_email', 'reports@example.com');
    PHASE4_TESTS_.forEach(function (t) {
      try {
        t[1]();
        results.push({ name: t[0], passed: true });
      } catch (e) {
        results.push({ name: t[0], passed: false, error: e.message });
      }
    });
  } finally {
    DB_OVERRIDE_ = prev.db;
    DRIVE_ROOT_OVERRIDE_ = prev.drive;
    MAIL_SENDER_OVERRIDE_ = prev.mail;
    if (prevWeekly === null) props.deleteProperty(PROP_LAST_WEEKLY_REPORT); else props.setProperty(PROP_LAST_WEEKLY_REPORT, prevWeekly);
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
    try { tmpFolder.setTrashed(true); } catch (e) { /* ignore */ }
  }
  var passed = results.filter(function (r) { return r.passed; }).length;
  results.forEach(function (r) {
    console.log((r.passed ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '  -> ' + r.error : ''));
  });
  console.log(passed + '/' + results.length + ' Phase 4 tests passed.');
  return { passed: passed, total: results.length, results: results };
}

var P4_ = {}; // shared state between tests

/** Monday of last full week, as yyyy-MM-dd. */
function p4Lw_() { return lastFullWeek_(toDateKey_(new Date())).start; }
function p4At_(dayOffset, hhmm) { return addDaysKey_(p4Lw_(), dayOffset) + 'T' + (hhmm || '10:00'); }

var PHASE4_TESTS_ = [

  ['saveAnalytics stores a snapshot with a computed engagement rate', function () {
    P4_.a = okData_(createEpisode({ title: 'Kenapa Langit Biru?' })).episode_id;
    P4_.b = okData_(createEpisode({ title: 'Mengapa Es Mencair?' })).episode_id;
    P4_.c = okData_(createEpisode({ title: 'Dari Mana <Hujan>?' })).episode_id;
    var s = okData_(saveAnalytics({ episode_id: P4_.a, platform: 'yt', recorded_at: p4At_(-3),
      views: '100', likes: 10, comments: 2, shares: 1, retention: '45,5' }), 'save');
    assertEq_(s.platform, 'YOUTUBE', 'alias yt');
    assertEq_(s.views, 100, 'views');
    assertEq_(s.retention, 45.5, 'decimal comma');
    assertEq_(s.engagement_rate, 13, '(10+2+1)/100');
    assertEq_(s.recorded_at, addDaysKey_(p4Lw_(), -3) + 'T10:00:00+07:00', 'time');
    var partial = okData_(saveAnalytics({ episode_id: P4_.b, platform: 'TIKTOK', recorded_at: p4At_(-10), views: 5 }));
    assertEq_(partial.engagement_rate, '', 'no rate without likes/comments/shares');
    var now = okData_(saveAnalytics({ episode_id: P4_.b, platform: 'FACEBOOK', views: 1 }), 'default now');
    assertEq_(now.recorded_at.slice(0, 10), toDateKey_(new Date()), 'recorded today');
  }],

  ['saveAnalytics validates input and warns when counters go down', function () {
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE' }), /at least one metric/, 'no metric');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', views: -1 }), /negative/, 'negative');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', views: '12,5' }), /whole number/, 'fraction');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', views: 'banyak' }), /not a number/, 'text');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', retention: 140 }), /0-100/, 'retention');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'MYSPACE', views: 1 }), /Unknown platform/, 'platform');
    failMsg_(saveAnalytics({ episode_id: 'EP-NOPE0000', platform: 'YOUTUBE', views: 1 }), /not found/, 'episode');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', views: 1, recorded_at: '2099-01-01T10:00' }), /future/, 'future');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', views: 1, recorded_at: 'kemarin' }), /not a valid date/, 'date');
    failMsg_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', recorded_at: p4At_(-3), views: 101 }), /.+/, 'duplicate time refused');
    var byId = {}; byId[P4_.a] = { episode_id: P4_.a };
    var nowMs = Date.now();
    var todayRec = buildSnapshot_({ episode_id: P4_.a, platform: 'TIKTOK', recorded_at: toDateKey_(new Date(nowMs)), views: 1 }, byId, { now: nowMs, dateOnlyNoon: true });
    assert_(parseDate_(todayRec.recorded_at).getTime() <= nowMs, 'today without a time is never in the future');
    var res = saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', recorded_at: p4At_(-2, '09:00'), views: 90 });
    okData_(res, 'lower value still saved');
    assert_(/Lower than the previous snapshot/.test(res.message), 'warning: ' + res.message);
    assertEq_(res.data.warnings.length, 1, 'one warning');
  }],

  ['Numbers: thousands separators, decimals, percentages', function () {
    [['1.234', true, 1234], ['1,234,567', true, 1234567], ['12 345', true, 12345], ['1.234,5', false, 1234.5],
      ['1,234.5', false, 1234.5], ['45%', false, 45], ['12,5', false, 12.5], ['7', true, 7], ['abc', true, null], ['1.2.3', false, null]]
      .forEach(function (c) { assertEq_(parseMetricNumber_(c[0], c[1]), c[2], c[0]); });
  }],

  ['CSV parser: quotes, semicolons, BOM, CRLF', function () {
    var t = parseCsv_('﻿a,b,c\r\n"x, y","he said ""hi""",3\r\n');
    assertEq_(t.length, 2, 'rows');
    assertEq_(t[1][0], 'x, y', 'quoted comma');
    assertEq_(t[1][1], 'he said "hi"', 'escaped quote');
    var s = parseCsv_('a;b\n1,5;2\n');
    assertEq_(s[1][0], '1,5', 'semicolon keeps decimal comma');
    var threw = false;
    try { parseCsv_('a,b\n"open,1\n'); } catch (e) { threw = /unclosed quote/.test(e.message); }
    assert_(threw, 'unclosed quote');
  }],

  ['importAnalyticsCsv checks first (dry run) and imports valid rows once', function () {
    var csv = 'Episode;Platform;Tanggal;Views;Likes;Comments;Shares\n' +
      '#2;TikTok;' + addDaysKey_(p4Lw_(), 3).split('-').reverse().join('/') + ';1.000;50;10;40\n' +
      'EP003;ig;' + addDaysKey_(p4Lw_(), 2) + ' 10:00;500;;;\n' +
      '9;YouTube;' + addDaysKey_(p4Lw_(), 2) + ';10;1;1;1\n' +
      '2;Friendster;' + addDaysKey_(p4Lw_(), 2) + ';10;1;1;1\n' +
      '2;TikTok;2099-01-01;10;1;1;1\n' +
      ';;;;;;\n';
    var before = dbFindAll_('ANALYTICS').length;
    var res = importAnalyticsCsv(csv);
    var d = okData_(res, 'dry run');
    assertEq_(d.dryRun, true, 'dry run by default');
    assertEq_(d.total, 5, 'blank line ignored');
    assertEq_(d.valid, 2, 'valid');
    assertEq_(d.errors, 3, 'errors');
    assert_(/future/.test(d.rows[4].message), 'future date-only row refused: ' + d.rows[4].message);
    assertEq_(dbFindAll_('ANALYTICS').length, before, 'nothing written');
    assert_(/does not exist/.test(d.rows[2].message) && d.rows[2].line === 4, 'line 4: ' + d.rows[2].message);
    assert_(/Unknown platform/.test(d.rows[3].message), 'platform error');
    assertEq_(d.rows[0].views, 1000, '1.000 = one thousand');
    assertEq_(d.rows[0].recorded_at, addDaysKey_(p4Lw_(), 3) + 'T12:00:00+07:00', 'dd/MM/yyyy at noon');
    var applied = okData_(importAnalyticsCsv(csv, { dryRun: false }), 'import');
    assertEq_(applied.imported, 2, 'imported');
    assertEq_(dbFindAll_('ANALYTICS').length, before + 2, 'two rows added');
    var again = okData_(importAnalyticsCsv(csv, { dryRun: false }), 'again');
    assertEq_(again.imported, 0, 'nothing new');
    assertEq_(again.duplicates, 2, 'duplicates skipped');
    var log = dbFindAll_('ACTIVITY_LOG', { action: 'importAnalyticsCsv' }).filter(function (l) { return /CSV import/.test(l.description); });
    assertEq_(log.length, 2, 'both imports logged');
    failMsg_(importAnalyticsCsv('views,likes\n1,2'), /Missing column/, 'missing columns');
    failMsg_(importAnalyticsCsv('   '), /empty/, 'empty');
    failMsg_(importAnalyticsCsv('episode,platform,date,views'), /header row and at least one/, 'header only');
  }],

  ['getEpisodeAnalytics groups snapshots per platform, oldest first', function () {
    var e = okData_(getEpisodeAnalytics(P4_.a), 'episode analytics');
    var yt = e.platforms.YOUTUBE;
    assertEq_(yt.snapshots.length, 2, 'two YouTube snapshots');
    assert_(yt.snapshots[0].recorded_at < yt.snapshots[1].recorded_at, 'sorted');
    assertEq_(yt.latest.views, 90, 'latest');
    assertEq_(e.totals.views.sum, 90, 'totals from latest');
    failMsg_(getEpisodeAnalytics('EP-NOPE0000'), /not found/, 'unknown');
  }],

  ['Period gains: differences of snapshots, new videos from 0, no baseline = incomplete', function () {
    okData_(saveAnalytics({ episode_id: P4_.a, platform: 'YOUTUBE', recorded_at: p4At_(2), views: 340, likes: 30, comments: 5, shares: 3 }));
    // b: TikTok published last week (counts from 0); c: Instagram published long ago, no baseline (incomplete)
    var tt = okData_(createPublication({ episode_id: P4_.b, platform: 'TIKTOK', status: 'DRAFT' }));
    okData_(markAsPublished(tt.publication_id, 'https://www.tiktok.com/@s/video/123456789'));
    dbUpdate_('PUBLISHING', tt.publication_id, { published_at: p4At_(1, '09:00') + ':00+07:00' });
    var ig = okData_(createPublication({ episode_id: P4_.c, platform: 'INSTAGRAM', status: 'DRAFT' }));
    okData_(markAsPublished(ig.publication_id, 'https://www.instagram.com/reel/AbC123/'));
    dbUpdate_('PUBLISHING', ig.publication_id, { published_at: p4At_(-20, '09:00') + ':00+07:00' });
    var g = periodGains_(p4Lw_(), addDaysKey_(p4Lw_(), 6), analyticsContext_(), 'w');
    var ctxNew = analyticsContext_();
    ctxNew.published[P4_.c + '|INSTAGRAM'] = addDaysKey_(p4Lw_(), 1);
    assertEq_(periodGains_(p4Lw_(), addDaysKey_(p4Lw_(), 6), ctxNew, 'w').totals.views.sum, 1745, 'published in the week: counts from 0 (+500)');
    // a: 340 - 90 (last before the week, the lower 09:00 snapshot) = 250; b: 1000 - 5 (earlier TikTok snapshot) = 995; c: incomplete
    assertEq_(g.totals.views.sum, 1245, 'views gained');
    assertEq_(g.pairs, 2, 'pairs with a gain');
    assertEq_(g.incomplete, 1, 'Instagram pair without baseline');
    assertEq_(g.platforms.YOUTUBE.gains.likes.count, 0, 'likes unknown: baseline had no likes recorded');
    assertEq_(g.platforms.TIKTOK.gains.likes.count, 0, 'TikTok baseline had no likes either');
    assertEq_(g.topEpisodes[0].episode_id, P4_.b, 'best episode');
    assertEq_(g.engagementRate, null, 'engagement hidden: the 09:00 baseline had no likes recorded');
    assertEq_(g.publishedCount, 1, 'one publication last week');
  }],

  ['getAnalyticsTrends returns weekly and monthly periods and validates options', function () {
    var w = okData_(getAnalyticsTrends({ periods: 3 }), 'weeks');
    assertEq_(w.periods.length, 3, 'three weeks');
    assertEq_(w.periods[1].start, p4Lw_(), 'second-to-last = last week');
    assertEq_(w.periods[1].totals.views.sum, 1245, 'same gains as periodGains_');
    assertEq_(w.periods[2].start, weekStart_(toDateKey_(new Date())), 'current week last');
    var m = okData_(getAnalyticsTrends({ granularity: 'month', periods: 2 }), 'months');
    assertEq_(m.periods.length, 2, 'two months');
    assertEq_(m.periods[1].label, toDateKey_(new Date()).slice(0, 7), 'current month');
    failMsg_(getAnalyticsTrends({ granularity: 'day' }), /granularity/, 'granularity');
    failMsg_(getAnalyticsTrends({ periods: 40 }), /periods/, 'periods');
  }],

  ['Weekly report: preview sends nothing; run emails once; force sends again', function () {
    var p = okData_(previewWeeklyReport(), 'preview');
    assertEq_(P4_.mails.length, 0, 'preview sends nothing');
    assertEq_(p.week.start, p4Lw_(), 'last full week');
    assertEq_(p.current.totals.views.sum, 1245, 'views');
    assertEq_(p.published.length, 1, 'published list');
    assertEq_(p.viewsChangePct, null, 'no comparison without previous-week data');
    assert_(p.notes.some(function (n) { return /left out/.test(n); }), 'incomplete note');
    assert_(p.email.html.indexOf('Dari Mana <Hujan>') === -1, 'title escaped in HTML');
    assert_(/1\.245/.test(p.email.subject), 'subject has views: ' + p.email.subject);
    var r1 = okData_(runWeeklyReport(), 'run');
    assertEq_(r1.sent, true, 'sent');
    assertEq_(P4_.mails.length, 1, 'one email');
    assertEq_(P4_.mails[0].to, 'reports@example.com', 'recipient');
    var r2 = okData_(runWeeklyReport(), 'run again');
    assertEq_(r2.sent, false, 'not sent twice');
    assert_(/already emailed/.test(r2.message), r2.message);
    assertEq_(P4_.mails.length, 1, 'still one');
    assertEq_(okData_(runWeeklyReport({ force: true })).sent, true, 'force');
    assertEq_(P4_.mails.length, 2, 'two after force');
    var log = dbFindAll_('ACTIVITY_LOG', { action: 'runWeeklyReport' }).filter(function (l) { return /emailed/.test(l.description); });
    assertEq_(log.length, 2, 'logged');
    assert_(log.every(function (l) { return l.description.indexOf('reports@example.com') === -1; }), 'address not logged');
    assert_(okData_(previewWeeklyReport()).alreadySent, 'preview shows already sent');
  }],

  ['Phase 4 responses are JSON-safe', function () {
    [getAnalyticsTrends(), getEpisodeAnalytics(P4_.a), previewWeeklyReport(), importAnalyticsCsv('x'), saveAnalytics(null)]
      .forEach(function (r, i) {
        var copy = JSON.parse(JSON.stringify(r));
        assert_(copy.hasOwnProperty('success') && copy.hasOwnProperty('message'), 'shape ' + i);
      });
  }]
];
