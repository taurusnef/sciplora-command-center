/**
 * Tests.gs — Phase 0 test suite.
 * -----------------------------------------------------------------------------
 * runPhase0Tests() runs against a TEMPORARY spreadsheet (never the real
 * database) and moves it to the Drive trash afterwards. Run it from the Apps
 * Script editor; results appear in the execution log.
 *
 * The same suite also runs locally under Node with mocked Google services:
 *   node tests/run-tests.js
 */

function runPhase0Tests() {
  var tmp = SpreadsheetApp.create('SCIPLORA_TEST_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss'));
  var prevOverride = DB_OVERRIDE_;
  DB_OVERRIDE_ = tmp;
  var results = [];
  try {
    PHASE0_TESTS_.forEach(function (t) {
      try {
        t[1](tmp);
        results.push({ name: t[0], passed: true });
      } catch (e) {
        results.push({ name: t[0], passed: false, error: e.message });
      }
    });
  } finally {
    DB_OVERRIDE_ = prevOverride;
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
  }
  var passed = results.filter(function (r) { return r.passed; }).length;
  results.forEach(function (r) {
    console.log((r.passed ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '  -> ' + r.error : ''));
  });
  console.log(passed + '/' + results.length + ' tests passed.');
  return { passed: passed, total: results.length, results: results };
}

/* ----------------------------- assertions ----------------------------- */

function assert_(cond, message) {
  if (!cond) throw new Error('Assertion failed: ' + message);
}

function assertEq_(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message || 'Values differ') + ': expected ' + JSON.stringify(expected) +
      ', got ' + JSON.stringify(actual));
  }
}

function assertThrows_(fn, pattern, message) {
  try {
    fn();
  } catch (e) {
    if (pattern && !pattern.test(e.message)) {
      throw new Error((message || 'Wrong error') + ': "' + e.message + '" does not match ' + pattern);
    }
    return e;
  }
  throw new Error((message || 'Expected an error') + ' (no error thrown)');
}

function sampleEpisode_(n) {
  return {
    episode_number: n, title: 'Kenapa Langit Biru? #' + n, category: 'Alam', topic: 'Cahaya',
    hook: 'Phoebe penasaran!', description: 'Deskripsi', story_summary: 'Ringkasan', status: 'IDEA'
  };
}

var ISO_RE_ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/;

/* ------------------------------- tests ------------------------------- */

var PHASE0_TESTS_ = [

  ['setupSchema_ creates all 10 sheets with exact headers', function (ss) {
    var report = setupSchema_(ss);
    SHEET_ORDER.forEach(function (name) {
      assertEq_(report[name].status, 'created', name + ' status');
      var sheet = ss.getSheetByName(name);
      assert_(sheet, name + ' exists');
      assertEq_(JSON.stringify(readHeaders_(sheet)), JSON.stringify(SCHEMA[name].columns), name + ' headers');
    });
    assertEq_(ss.getSheets().length, 10, 'sheet count (default sheet removed)');
  }],

  ['verifySchema_ reports a fresh database as healthy', function (ss) {
    var v = verifySchema_(ss);
    assert_(v.healthy, 'healthy; issues: ' + v.issues.join(' | '));
  }],

  ['seedDefaultSettings_ seeds once and never overwrites user values', function () {
    var added = seedDefaultSettings_();
    assertEq_(added.length, DEFAULT_SETTINGS.length, 'first seed count');
    setSetting_('brand_tagline', 'Custom tagline');
    var again = seedDefaultSettings_();
    assertEq_(again.length, 0, 'second seed adds nothing');
    assertEq_(getSetting_('brand_tagline'), 'Custom tagline', 'user value kept');
    assertEq_(JSON.stringify(getSetting_('platforms_enabled')), JSON.stringify(ENUMS.PLATFORM), 'JSON setting parsed');
  }],

  ['dbInsert_ generates ID and ISO timestamps', function () {
    var ep = dbInsert_('EPISODES', sampleEpisode_(1));
    assert_(/^EP-[0-9A-F]{8}$/.test(ep.episode_id), 'ID format: ' + ep.episode_id);
    assert_(ISO_RE_.test(ep.created_at), 'created_at ISO: ' + ep.created_at);
    assertEq_(ep.created_at, ep.updated_at, 'created == updated on insert');
    var stored = dbFindById_('EPISODES', ep.episode_id);
    assertEq_(stored.title, 'Kenapa Langit Biru? #1', 'stored title');
    assertEq_(stored.episode_number, 1, 'stored number is numeric');
    assertEq_(stored.created_at, ep.created_at, 'timestamp read back as identical string');
  }],

  ['dbInsert_ rejects missing required fields', function () {
    assertThrows_(function () { dbInsert_('EPISODES', { title: 'x' }); }, /episode_number is required/);
  }],

  ['dbInsert_ rejects invalid enum and number values', function () {
    var bad = sampleEpisode_(2); bad.status = 'DONE-ISH';
    assertThrows_(function () { dbInsert_('EPISODES', bad); }, /status must be one of/);
    var bad2 = sampleEpisode_(2); bad2.episode_number = 'abc';
    assertThrows_(function () { dbInsert_('EPISODES', bad2); }, /episode_number must be a number/);
  }],

  ['dbInsert_ normalizes enum case', function () {
    var e = sampleEpisode_(3); e.status = 'script ready';
    assertEq_(dbInsert_('EPISODES', e).status, 'SCRIPT READY', 'uppercased');
  }],

  ['dbInsert_ prevents duplicate unique keys and IDs', function () {
    assertThrows_(function () { dbInsert_('EPISODES', sampleEpisode_(1)); }, /same episode_number already exists/);
    var existing = dbFindAll_('EPISODES')[0];
    var dup = sampleEpisode_(99); dup.episode_id = existing.episode_id;
    assertThrows_(function () { dbInsert_('EPISODES', dup); }, /already exists/);
  }],

  ['composite uniqueness: one publication per episode + platform', function () {
    var ep = dbFindAll_('EPISODES', { episode_number: 1 })[0];
    dbInsert_('PUBLISHING', { episode_id: ep.episode_id, platform: 'youtube', status: 'DRAFT' });
    dbInsert_('PUBLISHING', { episode_id: ep.episode_id, platform: 'TIKTOK', status: 'DRAFT' });
    assertThrows_(function () {
      dbInsert_('PUBLISHING', { episode_id: ep.episode_id, platform: 'YOUTUBE', status: 'READY' });
    }, /same episode_id \+ platform/);
    assertEq_(dbFindAll_('PUBLISHING', { episode_id: ep.episode_id }).length, 2, 'two publications');
  }],

  ['dbFindAll_ filters by object and predicate', function () {
    assertEq_(dbFindAll_('EPISODES', { status: 'idea' }).length, 1, 'case-insensitive filter');
    assertEq_(dbFindAll_('EPISODES', function (e) { return e.episode_number >= 1; }).length, 2, 'predicate');
    assertEq_(dbFindById_('EPISODES', 'EP-NOPE0000'), null, 'missing id returns null');
  }],

  ['dbUpdate_ updates fields, keeps ID and created_at', function () {
    var ep = dbFindAll_('EPISODES', { episode_number: 1 })[0];
    var upd = dbUpdate_('EPISODES', ep.episode_id, { title: 'Judul Baru', status: 'APPROVED', created_at: '2000-01-01', bogus: 1 });
    assertEq_(upd.title, 'Judul Baru', 'title updated');
    assertEq_(upd.status, 'APPROVED', 'status updated');
    assertEq_(upd.created_at, ep.created_at, 'created_at immutable');
    assert_(ISO_RE_.test(upd.updated_at), 'updated_at ISO');
    assertEq_(dbFindById_('EPISODES', ep.episode_id).title, 'Judul Baru', 'persisted');
    assertThrows_(function () { dbUpdate_('EPISODES', ep.episode_id, { episode_id: 'EP-OTHER000' }); }, /cannot be changed/);
  }],

  ['dbUpdate_ validates and enforces uniqueness against other rows only', function () {
    var ep = dbFindAll_('EPISODES', { episode_number: 1 })[0];
    dbUpdate_('EPISODES', ep.episode_id, { episode_number: 1 }); // same row, same value: allowed
    assertThrows_(function () { dbUpdate_('EPISODES', ep.episode_id, { episode_number: 3 }); }, /already exists/);
    assertThrows_(function () { dbUpdate_('EPISODES', ep.episode_id, { status: 'NOPE' }); }, /status must be one of/);
    assertThrows_(function () { dbUpdate_('EPISODES', 'EP-MISSING0', { title: 'x' }); }, /not found/);
  }],

  ['dbDelete_ removes exactly the targeted row', function () {
    var a = dbInsert_('EPISODES', sampleEpisode_(10));
    var b = dbInsert_('EPISODES', sampleEpisode_(11));
    var before = dbFindAll_('EPISODES').length;
    var deleted = dbDelete_('EPISODES', a.episode_id);
    assertEq_(deleted.episode_id, a.episode_id, 'returns deleted record');
    assertEq_(dbFindAll_('EPISODES').length, before - 1, 'one fewer row');
    assertEq_(dbFindById_('EPISODES', a.episode_id), null, 'deleted gone');
    assert_(dbFindById_('EPISODES', b.episode_id), 'neighbour kept');
    assertThrows_(function () { dbDelete_('EPISODES', a.episode_id); }, /not found/);
  }],

  ['ANALYTICS and ACTIVITY_LOG are append-only', function () {
    var ep = dbFindAll_('EPISODES')[0];
    var snap = dbInsert_('ANALYTICS', { episode_id: ep.episode_id, platform: 'TIKTOK', recorded_at: '2026-12-01 10:00', views: 120, likes: 8 });
    assertEq_(snap.recorded_at, '2026-12-01T10:00:00+07:00', 'local time interpreted as Jakarta');
    assertThrows_(function () { dbUpdate_('ANALYTICS', snap.analytics_id, { views: 1 }); }, /append-only/);
    assertThrows_(function () { dbDelete_('ANALYTICS', snap.analytics_id); }, /append-only/);
    assertThrows_(function () {
      dbInsert_('ANALYTICS', { episode_id: ep.episode_id, platform: 'TIKTOK', recorded_at: '2026-12-01T10:00:00+07:00', views: 5 });
    }, /already exists/, 'duplicate snapshot');
    dbInsert_('ANALYTICS', { episode_id: ep.episode_id, platform: 'TIKTOK', recorded_at: '2026-12-02 10:00', views: 300 });
    assertEq_(dbFindAll_('ANALYTICS').length, 2, 'history kept');
    assertThrows_(function () {
      dbInsert_('ANALYTICS', { episode_id: ep.episode_id, platform: 'TIKTOK', recorded_at: '2026-12-03', views: -1 });
    }, /must not be negative/);
  }],

  ['invalid timestamps are rejected', function () {
    var ep = dbFindAll_('EPISODES')[0];
    assertThrows_(function () {
      dbInsert_('SCHEDULE', { episode_id: ep.episode_id, platform: 'YOUTUBE', scheduled_at: '2026-02-31 10:00', status: 'PENDING' });
    }, /valid date/);
    assertThrows_(function () {
      dbInsert_('SCHEDULE', { episode_id: ep.episode_id, platform: 'YOUTUBE', scheduled_at: 'besok', status: 'PENDING' });
    }, /valid date/);
    var s = dbInsert_('SCHEDULE', { episode_id: ep.episode_id, platform: 'YOUTUBE', scheduled_at: '2026-12-15T17:00:00+07:00', status: 'PENDING' });
    assertEq_(s.notification_sent, false, 'boolean default false');
  }],

  ['text that looks like a formula is stored literally', function () {
    var idea = dbInsert_('IDEAS', { title: '=HYPERLINK("http://x")', status: 'NEW' });
    assertEq_(dbFindById_('IDEAS', idea.idea_id).title, '=HYPERLINK("http://x")', 'literal text');
  }],

  ['numeric-looking text stays text', function () {
    var idea = dbInsert_('IDEAS', { title: '007', topic: '2026-12-11', status: 'NEW' });
    var back = dbFindById_('IDEAS', idea.idea_id);
    assertEq_(back.title, '007', 'leading zeros kept');
    assertEq_(back.topic, '2026-12-11', 'date-like text kept as text');
  }],

  ['re-running setupSchema_ preserves all data', function (ss) {
    var counts = {};
    SHEET_ORDER.forEach(function (n) { counts[n] = dbFindAll_(n).length; });
    var report = setupSchema_(ss);
    SHEET_ORDER.forEach(function (n) {
      assertEq_(report[n].status, 'ok', n + ' status on re-run');
      assertEq_(dbFindAll_(n).length, counts[n], n + ' row count unchanged');
    });
  }],

  ['setupSchema_ appends missing trailing columns without touching data', function (ss) {
    var sheet = ss.getSheetByName('IDEAS');
    var rowsBefore = dbFindAll_('IDEAS');
    // Simulate an older schema: blank out the last header (created_at).
    var lastCol = SCHEMA.IDEAS.columns.length;
    sheet.getRange(1, lastCol).setValue('');
    var savedCreated = sheet.getRange(2, lastCol, sheet.getLastRow() - 1, 1).getValues();
    var report = setupSchema_(ss);
    assertEq_(report.IDEAS.status, 'columns_added', 'status');
    assertEq_(JSON.stringify(readHeaders_(sheet)), JSON.stringify(SCHEMA.IDEAS.columns), 'headers restored');
    assertEq_(JSON.stringify(sheet.getRange(2, lastCol, sheet.getLastRow() - 1, 1).getValues()), JSON.stringify(savedCreated), 'cells kept');
    assertEq_(dbFindAll_('IDEAS').length, rowsBefore.length, 'row count');
  }],

  ['setupSchema_ refuses to modify a sheet with mismatched headers', function (ss) {
    var sheet = ss.getSheetByName('CAPTIONS');
    sheet.getRange(1, 2).setValue('wrong_column');
    var report = setupSchema_(ss);
    assertEq_(report.CAPTIONS.status, 'error', 'reported as error');
    assertEq_(sheet.getRange(1, 2).getValue(), 'wrong_column', 'header left unchanged');
    var v = verifySchema_(ss);
    assert_(!v.healthy, 'verify flags it');
    assert_(v.issues.join(' ').indexOf('CAPTIONS: header mismatch') !== -1, 'issue text');
    sheet.getRange(1, 2).setValue('episode_id'); // restore
    assert_(verifySchema_(ss).healthy, 'healthy after restore');
  }],

  ['verifySchema_ detects duplicate IDs written outside the app', function (ss) {
    var sheet = ss.getSheetByName('EPISODES');
    var first = sheet.getRange(2, 1, 1, SCHEMA.EPISODES.columns.length).getValues()[0].slice();
    first[1] = 777; // different episode_number, same episode_id
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, first.length).setValues([first]);
    var v = verifySchema_(ss);
    assert_(!v.healthy, 'unhealthy');
    assert_(v.issues.join(' ').indexOf('duplicate episode_id') !== -1, 'duplicate reported: ' + v.issues.join(' | '));
    sheet.deleteRow(sheet.getLastRow());
    assert_(verifySchema_(ss).healthy, 'healthy after cleanup');
  }],

  ['logActivity_ appends entries and getRecentActivity_ sorts newest first', function () {
    assert_(logActivity_('testAction', 'TEST', 'X-1', 'first', 'INFO'), 'logged');
    var recent = getRecentActivity_(5);
    assert_(recent.length >= 1, 'has entries');
    assertEq_(recent[0].action, 'testAction', 'newest first');
    assert_(ISO_RE_.test(recent[0].timestamp), 'timestamp ISO');
  }],

  ['apiCall_ returns the standard response shape', function () {
    var ok = apiCall_('t', function () { return { a: 1 }; });
    assertEq_(JSON.stringify(ok), JSON.stringify({ success: true, data: { a: 1 }, message: '' }), 'success shape');
    var okMsg = apiCall_('t', function () { return respond_([1], 'done'); });
    assertEq_(okMsg.message, 'done', 'custom message');
    var bad = apiCall_('t', function () { throw new ValidationError('nope'); });
    assertEq_(JSON.stringify(bad), JSON.stringify({ success: false, data: null, message: 'nope' }), 'error shape');
    var logged = dbFindAll_('ACTIVITY_LOG', { result: 'FAILURE', error_message: 'nope' });
    assertEq_(logged.length, 1, 'failure logged');
  }],

  ['unknown tables and bad IDs are rejected', function () {
    assertThrows_(function () { dbFindAll_('NOPE'); }, /Unknown table/);
    assertThrows_(function () { dbFindById_('EPISODES', ''); }, /required/);
    assertThrows_(function () { dbUpdate_('EPISODES', null, {}); }, /required/);
    assertThrows_(function () { dbInsert_('EPISODES', 'string'); }, /must be an object/);
  }]
];
