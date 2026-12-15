/**
 * TestsPhase3.gs — Phase 3 test suite (publishing workflow).
 * -----------------------------------------------------------------------------
 * runPhase3Tests() is safe to run on the real project:
 *   - data goes to a TEMPORARY spreadsheet (trashed afterwards),
 *   - Drive folders and files go to a TEMPORARY folder (trashed afterwards),
 *   - nothing is posted, emailed or scheduled outside the temporary data.
 * Locally: node tests/run-tests.js
 */

function runPhase3Tests() {
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
  var tmp = SpreadsheetApp.create('SCIPLORA_TEST_P3_' + stamp);
  var tmpFolder = DriveApp.createFolder('SCIPLORA_TEST_P3_DRIVE_' + stamp);
  var prev = { db: DB_OVERRIDE_, drive: DRIVE_ROOT_OVERRIDE_ };
  DB_OVERRIDE_ = tmp;
  DRIVE_ROOT_OVERRIDE_ = tmpFolder;
  var results = [];
  try {
    setupSchema_(tmp);
    seedDefaultSettings_();
    setSetting_('publishing_days', '["MON","WED","FRI"]');
    setSetting_('publishing_time', '17:00');
    setSetting_('publishing_target_per_week', '3');
    PHASE3_TESTS_.forEach(function (t) {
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
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
    try { tmpFolder.setTrashed(true); } catch (e) { /* ignore */ }
  }
  var passed = results.filter(function (r) { return r.passed; }).length;
  results.forEach(function (r) {
    console.log((r.passed ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '  -> ' + r.error : ''));
  });
  console.log(passed + '/' + results.length + ' Phase 3 tests passed.');
  return { passed: passed, total: results.length, results: results };
}

var P3_ = {}; // shared state between tests

/** A Monday at least `weeks` weeks from today (yyyy-MM-dd). */
function p3Monday_(weeks) {
  var key = addDaysKey_(toDateKey_(new Date()), 7 * weeks);
  return weekStart_(key);
}

function p3Episode_(title) {
  var ep = okData_(createEpisode({ title: title, topic: 'Uji', category: 'Tes' }), 'create ' + title);
  okData_(approveEpisode(ep.episode_id), 'approve ' + title);
  return ep.episode_id;
}

function p3Pubs_(episodeId) {
  var by = {};
  dbFindAll_('PUBLISHING', { episode_id: episodeId }).forEach(function (p) { by[p.platform] = p; });
  return by;
}

var PHASE3_TESTS_ = [

  ['Planner: proposes the first preferred day at publishing_time for every platform', function () {
    P3_.ep1 = p3Episode_('Mengapa Bulan Berubah Bentuk?');
    var mon = p3Monday_(10);
    var s = okData_(suggestPublishingSlots(P3_.ep1, { from: mon }), 'suggest');
    assertEq_(s.date, mon, 'Monday is a preferred day');
    assertEq_(s.time, '17:00', 'time from settings');
    assertEq_(s.slots.length, 4, 'four platforms');
    s.slots.forEach(function (sl) {
      assertEq_(sl.action, 'create', sl.platform + ' action');
      assertEq_(sl.scheduled_at, mon + 'T17:00:00+07:00', sl.platform + ' time');
    });
    assertEq_(dbFindAll_('PUBLISHING').length, 0, 'suggest writes nothing');
    var tue = addDaysKey_(mon, 1);
    assertEq_(okData_(suggestPublishingSlots(P3_.ep1, { from: tue })).date, addDaysKey_(mon, 2), 'Tuesday → Wednesday');
    failMsg_(suggestPublishingSlots(P3_.ep1, { from: '2026-02-31' }), /date/, 'bad from');
  }],

  ['scheduleEpisode creates DRAFT records with dates and PENDING schedule rows', function () {
    var mon = p3Monday_(10);
    var plan = okData_(suggestPublishingSlots(P3_.ep1, { from: mon }));
    var r = okData_(scheduleEpisode(P3_.ep1, { slots: plan.slots.map(function (s) { return { platform: s.platform, scheduled_at: s.scheduled_at }; }) }), 'schedule');
    assertEq_(r.created.length, 4, 'created');
    assertEq_(r.updated.length, 0, 'updated');
    var pubs = p3Pubs_(P3_.ep1);
    ENUMS.PLATFORM.forEach(function (p) {
      assertEq_(pubs[p].status, 'DRAFT', p + ' status kept as DRAFT');
      assertEq_(pubs[p].scheduled_at, mon + 'T17:00:00+07:00', p + ' date');
    });
    var sched = dbFindAll_('SCHEDULE', { episode_id: P3_.ep1 });
    assertEq_(sched.length, 4, 'four schedule rows');
    assert_(sched.every(function (x) { return x.status === 'PENDING'; }), 'all PENDING');
    // Second run with markScheduled updates, never duplicates.
    var r2 = okData_(scheduleEpisode(P3_.ep1, { slots: [{ platform: 'YOUTUBE', scheduled_at: mon + 'T18:00' }], markScheduled: true }));
    assertEq_(r2.updated.length, 1, 'updated one');
    assertEq_(dbFindAll_('PUBLISHING', { episode_id: P3_.ep1 }).length, 4, 'still four records');
    assertEq_(p3Pubs_(P3_.ep1).YOUTUBE.status, 'SCHEDULED', 'markScheduled');
    assertEq_(p3Pubs_(P3_.ep1).YOUTUBE.scheduled_at, mon + 'T18:00:00+07:00', 'new time');
    var yt = dbFindAll_('SCHEDULE', { episode_id: P3_.ep1, platform: 'YOUTUBE' });
    assertEq_(yt.filter(function (x) { return x.status === 'PENDING'; }).length, 1, 'one pending YouTube row');
  }],

  ['Planner skips taken days and full weeks', function () {
    var mon = p3Monday_(10);
    P3_.ep2 = p3Episode_('Dari Mana Datangnya Hujan?');
    assertEq_(okData_(suggestPublishingSlots(P3_.ep2, { from: mon })).date, addDaysKey_(mon, 2), 'Monday taken by ep1 → Wednesday');
    setSetting_('publishing_target_per_week', '1');
    var s = okData_(suggestPublishingSlots(P3_.ep2, { from: mon }));
    assertEq_(s.date, addDaysKey_(mon, 7), 'week full (target 1) → next Monday');
    assert_(s.notes.length > 0, 'note explains the move');
    setSetting_('publishing_target_per_week', '3');
  }],

  ['scheduleEpisode validates input and warns about same-day conflicts', function () {
    var mon = p3Monday_(10);
    failMsg_(scheduleEpisode(P3_.ep2, { slots: [] }), /at least one/, 'empty');
    failMsg_(scheduleEpisode(P3_.ep2, { slots: [{ platform: 'MYSPACE', scheduled_at: mon + 'T10:00' }] }), /Unknown platform/, 'platform');
    failMsg_(scheduleEpisode(P3_.ep2, { slots: [{ platform: 'TIKTOK', scheduled_at: mon + 'T10:00' }, { platform: 'tiktok', scheduled_at: mon + 'T11:00' }] }), /twice/, 'duplicate');
    failMsg_(scheduleEpisode(P3_.ep2, { slots: [{ platform: 'TIKTOK', scheduled_at: '2020-01-01T10:00' }] }), /past/, 'past');
    failMsg_(scheduleEpisode(P3_.ep2, { slots: [{ platform: 'TIKTOK', scheduled_at: 'soon' }] }), /not a valid/, 'garbage');
    failMsg_(scheduleEpisode('EP-NOPE0000', { slots: [{ platform: 'TIKTOK', scheduled_at: mon + 'T10:00' }] }), /not found/, 'episode');
    var res = scheduleEpisode(P3_.ep2, { slots: [{ platform: 'TIKTOK', scheduled_at: mon + 'T20:00' }] });
    var d = okData_(res, 'schedule with conflict');
    assertEq_(d.warnings.length, 1, 'one conflict warning');
    assert_(/conflict/.test(res.message), 'message mentions conflict');
    assertEq_(dbFindAll_('PUBLISHING', { episode_id: P3_.ep2 }).length, 1, 'only TikTok created');
    var rej = okData_(createEpisode({ title: 'Ditolak' }));
    okData_(updateEpisode(rej.episode_id, { status: 'REJECTED' }));
    failMsg_(scheduleEpisode(rej.episode_id, { slots: [{ platform: 'TIKTOK', scheduled_at: mon + 'T10:00' }] }), /REJECTED/, 'rejected');
    failMsg_(suggestPublishingSlots(rej.episode_id), /REJECTED/, 'rejected suggest');
  }],

  ['reschedulePublication moves the record and its schedule row', function () {
    var mon = p3Monday_(10);
    var fb = p3Pubs_(P3_.ep1).FACEBOOK;
    var target = addDaysKey_(mon, 4) + 'T09:30';
    var r = okData_(reschedulePublication(fb.publication_id, target), 'reschedule');
    assertEq_(r.scheduled_at, addDaysKey_(mon, 4) + 'T09:30:00+07:00', 'new date');
    var rows = dbFindAll_('SCHEDULE', { episode_id: P3_.ep1, platform: 'FACEBOOK' });
    assertEq_(rows.filter(function (x) { return x.status === 'PENDING'; }).length, 1, 'one pending row');
    assertEq_(rows.filter(function (x) { return x.status === 'PENDING'; })[0].scheduled_at, r.scheduled_at, 'row follows');
    assert_(rows.some(function (x) { return x.status === 'CANCELLED'; }), 'old row cancelled');
    failMsg_(reschedulePublication(fb.publication_id, '2020-05-05T10:00'), /past/, 'past');
    failMsg_(reschedulePublication(fb.publication_id, ''), /choose/, 'empty');
    okData_(updatePublication(fb.publication_id, { status: 'CANCELLED' }));
    assertEq_(okData_(reschedulePublication(fb.publication_id, target)).status, 'DRAFT', 'cancelled → DRAFT when moved');
  }],

  ['markPublicationFailed stores the reason; retryPublication clears it', function () {
    var mon = p3Monday_(10);
    var ig = p3Pubs_(P3_.ep1).INSTAGRAM;
    failMsg_(markPublicationFailed(ig.publication_id, '  '), /what went wrong/, 'reason required');
    failMsg_(markPublicationFailed(ig.publication_id, new Array(502).join('x')), /at most/, 'reason too long');
    var f = okData_(markPublicationFailed(ig.publication_id, 'Upload ditolak: format audio'), 'fail');
    assertEq_(f.status, 'FAILED', 'status');
    assertEq_(f.last_error, 'Upload ditolak: format audio', 'last_error');
    var log = dbFindAll_('ACTIVITY_LOG', { action: 'markPublicationFailed' }).filter(function (l) { return /marked FAILED/.test(l.description); });
    assertEq_(log.length, 1, 'logged once');
    assertEq_(log[0].error_message, 'Upload ditolak: format audio', 'reason in log');
    assertEq_(log[0].result, 'FAILURE', 'log result');
    failMsg_(retryPublication(p3Pubs_(P3_.ep1).TIKTOK.publication_id), /Only FAILED or CANCELLED/, 'retry DRAFT refused');
    failMsg_(retryPublication(ig.publication_id, '2020-01-01T08:00'), /past/, 'retry past');
    var r = okData_(retryPublication(ig.publication_id, addDaysKey_(mon, 9) + 'T17:00'), 'retry');
    assertEq_(r.status, 'READY', 'READY');
    assertEq_(r.last_error, '', 'error cleared');
    assertEq_(r.scheduled_at, addDaysKey_(mon, 9) + 'T17:00:00+07:00', 'new date');
  }],

  ['Post URLs: platform post ID parsed, host checked', function () {
    var cases = [
      ['YOUTUBE', 'https://www.youtube.com/shorts/AbC_12345xy', true, 'AbC_12345xy'],
      ['YOUTUBE', 'https://youtu.be/Zz9-8yy7Ww6', true, 'Zz9-8yy7Ww6'],
      ['YOUTUBE', 'https://m.youtube.com/watch?v=Qq1234567890&t=3', true, 'Qq1234567890'],
      ['INSTAGRAM', 'https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=x', true, 'C1a2B3c4D5e'],
      ['TIKTOK', 'https://www.tiktok.com/@sciplora/video/7312345678901234567', true, '7312345678901234567'],
      ['FACEBOOK', 'https://www.facebook.com/reel/1234567890123', true, '1234567890123'],
      ['FACEBOOK', 'https://www.facebook.com/sciplora/videos/987654321/', true, '987654321'],
      ['TIKTOK', 'https://www.youtube.com/shorts/AbC_12345xy', false, ''],
      ['INSTAGRAM', 'https://evilinstagram.com/reel/abc', false, ''],
      ['INSTAGRAM', 'https://www.instagram.com/sciplora/', true, '']
    ];
    cases.forEach(function (c) {
      var r = parsePostUrl_(c[0], c[1]);
      assertEq_(r.hostOk, c[2], c[1] + ' hostOk');
      assertEq_(r.id, c[3], c[1] + ' id');
    });
  }],

  ['markAsPublished fills platform_post_id, clears last_error, flags a wrong host', function () {
    var ig = p3Pubs_(P3_.ep1).INSTAGRAM;
    okData_(updatePublication(ig.publication_id, { status: 'FAILED' }));
    dbUpdate_('PUBLISHING', ig.publication_id, { last_error: 'old error' });
    var res = markAsPublished(ig.publication_id, 'https://www.instagram.com/reel/C9x8Y7z6W5v/');
    var r = okData_(res, 'publish');
    assertEq_(r.platform_post_id, 'C9x8Y7z6W5v', 'post id parsed');
    assertEq_(r.last_error, '', 'last_error cleared');
    assert_(!/does not look like/.test(res.message), 'no host warning');
    var tt = p3Pubs_(P3_.ep1).TIKTOK;
    var res2 = markAsPublished(tt.publication_id, 'https://example.com/v/1');
    okData_(res2);
    assert_(/does not look like a TikTok URL/.test(res2.message), 'host warning: ' + res2.message);
    assertEq_(p3Pubs_(P3_.ep1).TIKTOK.platform_post_id, '', 'no id from a foreign URL');
    var manual = p3Pubs_(P3_.ep2).TIKTOK;
    okData_(updatePublication(manual.publication_id, { platform_post_id: 'MANUAL-1' }));
    okData_(markAsPublished(manual.publication_id, 'https://www.tiktok.com/@s/video/111222333'));
    assertEq_(p3Pubs_(P3_.ep2).TIKTOK.platform_post_id, 'MANUAL-1', 'a typed ID is never overwritten');
    failMsg_(reschedulePublication(manual.publication_id, addDaysKey_(p3Monday_(10), 3) + 'T10:00'), /already published/, 'published cannot move');
    failMsg_(markPublicationFailed(manual.publication_id, 'x'), /already published/, 'published cannot fail');
  }],

  ['getPublicationWorkflow derives the steps from the record and Drive', function () {
    var yt = p3Pubs_(P3_.ep1).YOUTUBE;
    var w = okData_(getPublicationWorkflow(yt.publication_id), 'workflow');
    assertEq_(w.tool.name, 'YouTube Studio', 'native tool');
    assertEq_(w.steps.length, 7, 'seven steps');
    var by = {};
    w.steps.forEach(function (s) { by[s.id] = s; });
    assertEq_(by.caption.done, false, 'no caption yet');
    assertEq_(by.video.done, false, 'no video yet');
    assertEq_(by.date.done, true, 'date set');
    assertEq_(by.native.done, true, 'SCHEDULED counts as in the tool');
    assertEq_(w.nextStep, 'caption', 'next step');
    assert_(w.issues.length > 0, 'issues reported');
    okData_(updatePublication(yt.publication_id, { caption: 'Halo!', hashtags: '#SciPlora' }));
    var ep = dbFindById_('EPISODES', P3_.ep1);
    var render = childFoldersNamed_(DriveApp.getFolderById(ep.drive_folder_id), '05_Render')[0];
    render.createFile('EP001_final.mp4', 'x', 'video/mp4');
    var w2 = okData_(getPublicationWorkflow(yt.publication_id));
    w2.steps.forEach(function (s) { by[s.id] = s; });
    assertEq_(by.caption.done, true, 'caption done');
    assertEq_(by.video.done, true, 'video found in Drive');
    assertEq_(w2.nextStep, 'published', 'only publishing left');
    assertEq_(w2.copyText, 'Halo!\n\n#SciPlora', 'copy text');
    assert_(w2.progress > w.progress && w2.progress < 100, 'progress grows');
    failMsg_(getPublicationWorkflow('PUB-NOPE0000'), /not found/, 'unknown');
  }],

  ['History filters by status, platform and dates; CSV is quoted and formula-safe', function () {
    var h = okData_(getPublicationHistory(), 'history');
    assertEq_(h.total, 3, 'three published (IG, TT of ep1, TT of ep2)');
    assert_(h.rows.every(function (r) { return r.status === 'PUBLISHED'; }), 'default = published');
    assertEq_(h.byPlatform.TIKTOK, 2, 'by platform');
    assertEq_(okData_(getPublicationHistory({ platform: 'INSTAGRAM' })).total, 1, 'platform filter');
    var today = toDateKey_(new Date());
    assertEq_(okData_(getPublicationHistory({ from: today, to: today })).total, 3, 'today');
    assertEq_(okData_(getPublicationHistory({ to: addDaysKey_(today, -1) })).total, 0, 'before today');
    assertEq_(okData_(getPublicationHistory({ statuses: ['CANCELLED', 'FAILED'] })).total, 0, 'no failed/cancelled left');
    failMsg_(getPublicationHistory({ statuses: ['DRAFT'] }), /History status/, 'bad status');
    failMsg_(getPublicationHistory({ from: '2026-13-01' }), /date/, 'bad date');
    failMsg_(getPublicationHistory({ from: '2026-12-10', to: '2026-12-01' }), /after/, 'range');
    var ep = dbFindById_('EPISODES', P3_.ep2);
    dbUpdate_('EPISODES', P3_.ep2, { title: '=HYPERLINK("x")' });
    var c = okData_(exportPublicationHistoryCsv(), 'csv');
    var lines = c.csv.split('\r\n');
    assertEq_(lines[0], 'episode_number,episode_title,platform,status,scheduled_at,published_at,post_url,platform_post_id,last_error', 'header');
    assertEq_(lines.length, 4, 'header + 3 rows');
    assertEq_(c.rows, 3, 'row count');
    assert_(c.csv.indexOf('"\'=HYPERLINK(""x"")"') !== -1, 'formula guarded and quotes doubled');
    assert_(/^sciplora_publication_history_\d{4}-\d{2}-\d{2}\.csv$/.test(c.filename), 'filename');
    dbUpdate_('EPISODES', P3_.ep2, { title: ep.title });
  }],

  ['Phase 3 responses are JSON-safe', function () {
    var calls = [
      suggestPublishingSlots(P3_.ep2), getPublicationHistory(), exportPublicationHistoryCsv({ platform: 'TIKTOK' }),
      getPublicationWorkflow(p3Pubs_(P3_.ep1).YOUTUBE.publication_id), scheduleEpisode(P3_.ep2, {}), retryPublication('')
    ];
    calls.forEach(function (r, i) {
      var copy = JSON.parse(JSON.stringify(r));
      assert_(copy.hasOwnProperty('success') && copy.hasOwnProperty('message'), 'shape ' + i);
    });
  }]
];
