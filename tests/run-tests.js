#!/usr/bin/env node
/**
 * run-tests.js — runs the Apps Script sources locally against gas-mock.js.
 *
 *   node tests/run-tests.js
 *
 * 1. Loads every *.gs file in the project root into one VM context (the same
 *    shared global scope Apps Script uses).
 * 2. Runs runPhase0Tests() .. runPhase5Tests() (temp sheet),
 *    then trigger / MailApp tests that only make sense against mocks.
 * 3. Runs integration tests of the public setupDatabase()/verifyDatabase()/
 *    getSystemHealth() flow, including Drive folder handling and idempotency.
 * Exit code 0 = all passed.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createGasMocks } = require('./gas-mock');

const ROOT = path.resolve(__dirname, '..');

function loadProject() {
  const mocks = createGasMocks();
  const context = vm.createContext({ ...mocks.globals });
  mocks.bindContext(context, ROOT);
  const files = fs.readdirSync(ROOT).filter((f) => f.endsWith('.gs')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), context, { filename: f });
  }
  return { g: context, mocks, files };
}

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name]); } catch (e) { results.push([false, name, e.message]); }
}
function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }

/* ---------------- 1. Tests.gs suite (same code that runs in Apps Script) ---------------- */
{
  const { g, mocks, files } = loadProject();
  console.log('Loaded: ' + files.join(', '));
  const r = g.runPhase0Tests();
  for (const t of r.results) results.push([t.passed, '[Tests.gs] ' + t.name, t.error]);
  test('[Tests.gs] temp spreadsheet is trashed after the run', () => {
    const tmp = [...mocks.internals.files.values()].filter((f) => f.getName().startsWith('SCIPLORA_TEST_'));
    assert(tmp.length === 1 && tmp[0].isTrashed(), 'temp file trashed');
  });
  test('[Tests.gs] lock never left held', () => assert(!mocks.internals.isLockHeld(), 'lock released'));
}

/* ---------------- 1b. TestsPhase1.gs suite (dashboard API) ---------------- */
{
  const { g, mocks } = loadProject();
  const r = g.runPhase1Tests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase1.gs] ' + t.name, t.error]);
  test('[TestsPhase1.gs] temp spreadsheet trashed, lock released', () => {
    const tmp = [...mocks.internals.files.values()].filter((f) => f.getName().startsWith('SCIPLORA_TEST_P1_'));
    assert(tmp.length === 1 && tmp[0].isTrashed(), 'temp file trashed');
    assert(!mocks.internals.isLockHeld(), 'lock released');
  });
}

/* ---------------- 1b2. TestsPhase2.gs suite (automation) ---------------- */
{
  const { g, mocks } = loadProject();
  const r = g.runPhase2Tests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase2.gs] ' + t.name, t.error]);
  test('[TestsPhase2.gs] temp spreadsheet and folder trashed, no real mail, lock released', () => {
    const tmp = [...mocks.internals.files.values()].filter((f) => f.getName().startsWith('SCIPLORA_TEST_P2_'));
    assert(tmp.length === 1 && tmp[0].isTrashed(), 'temp spreadsheet trashed');
    const dirs = [...mocks.internals.folders.values()].filter((f) => f.name.startsWith('SCIPLORA_TEST_P2_DRIVE_'));
    assert(dirs.length === 1 && dirs[0].isTrashed(), 'temp folder trashed');
    assert(mocks.internals.mails.length === 0, 'MailApp never called by the suite');
    assert(mocks.internals.props.get('SCIPLORA_LAST_DAILY_RUN') === undefined, 'last-run property restored');
    assert(!mocks.internals.isLockHeld(), 'lock released');
  });
}

/* ---------------- 1b2b. TestsPhase3.gs suite (publishing workflow) ---------------- */
{
  const { g, mocks } = loadProject();
  const r = g.runPhase3Tests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase3.gs] ' + t.name, t.error]);
  test('[TestsPhase3.gs] temp spreadsheet and folder trashed, no mail, lock released', () => {
    const tmp = [...mocks.internals.files.values()].filter((f) => f.getName().startsWith('SCIPLORA_TEST_P3_'));
    assert(tmp.length === 1 && tmp[0].isTrashed(), 'temp spreadsheet trashed');
    const dirs = [...mocks.internals.folders.values()].filter((f) => f.name.startsWith('SCIPLORA_TEST_P3_DRIVE_'));
    assert(dirs.length === 1 && dirs[0].isTrashed(), 'temp folder trashed');
    assert(mocks.internals.mails.length === 0, 'MailApp never called');
    assert(!mocks.internals.isLockHeld(), 'lock released');
  });
}

/* ---------------- 1b2c. TestsPhase4.gs suite (analytics, CSV, weekly report) ---------------- */
{
  const { g, mocks } = loadProject();
  mocks.internals.props.set('SCIPLORA_LAST_WEEKLY_REPORT', '{"week":"2000-01-03"}');
  const r = g.runPhase4Tests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase4.gs] ' + t.name, t.error]);
  test('[TestsPhase4.gs] temp files trashed, no real mail, weekly property restored, no triggers', () => {
    const tmp = [...mocks.internals.files.values()].filter((f) => f.getName().startsWith('SCIPLORA_TEST_P4_'));
    assert(tmp.length === 1 && tmp[0].isTrashed(), 'temp spreadsheet trashed');
    const dirs = [...mocks.internals.folders.values()].filter((f) => f.name.startsWith('SCIPLORA_TEST_P4_DRIVE_'));
    assert(dirs.length === 1 && dirs[0].isTrashed(), 'temp folder trashed');
    assert(mocks.internals.mails.length === 0, 'MailApp never called');
    assert(mocks.internals.props.get('SCIPLORA_LAST_WEEKLY_REPORT') === '{"week":"2000-01-03"}', 'property restored');
    assert(mocks.internals.triggers.length === 0, 'no triggers');
    assert(!mocks.internals.isLockHeld(), 'lock released');
  });
}

/* ---------------- 1b2d. TestsPhase5.gs suite (YouTube sync, fake client) ---------------- */
{
  const { g, mocks } = loadProject();
  mocks.internals.props.set('SCIPLORA_YT_CHANNEL', '{"id":"UC_keep","title":"Keep"}');
  const r = g.runPhase5Tests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase5.gs] ' + t.name, t.error]);
  test('[TestsPhase5.gs] temp spreadsheet trashed, channel restored, fake client removed', () => {
    const tmp = [...mocks.internals.files.values()].filter((f) => f.getName().startsWith('SCIPLORA_TEST_P5_'));
    assert(tmp.length === 1 && tmp[0].isTrashed(), 'temp spreadsheet trashed');
    assert(mocks.internals.props.get('SCIPLORA_YT_CHANNEL') === '{"id":"UC_keep","title":"Keep"}', 'channel restored');
    assert(mocks.internals.props.get('SCIPLORA_YT_LAST_SYNC') === undefined, 'last sync restored');
    assert(g.YT_CLIENT_OVERRIDE_ === null, 'override removed');
    assert(!mocks.internals.isLockHeld(), 'lock released');
  });
}
{
  const { g } = loadProject();
  const r = g.runPhase5ImportTests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase5Import.gs] ' + t.name, t.error]);
}
{
  const { g, mocks } = loadProject();
  mocks.internals.props.set('SCIPLORA_YT_UPLOAD_AUTH', '{"refreshToken":"KEEP"}');
  const r = g.runPhase5UploadTests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase5Upload.gs] ' + t.name, t.error]);
  test('[TestsPhase5Upload.gs] properties restored, temp files trashed, no secret in the log', () => {
    assert(mocks.internals.props.get('SCIPLORA_YT_UPLOAD_AUTH') === '{"refreshToken":"KEEP"}', 'permission restored');
    assert(!mocks.internals.props.has('SCIPLORA_YT_CLIENT_SECRET'), 'secret removed');
    assert(g.YT_HTTP_OVERRIDE_ === null, 'override removed');
    const dirs = [...mocks.internals.folders.values()].filter((f) => f.name.startsWith('SCIPLORA_TEST_P5U_'));
    assert(dirs.length === 1 && dirs[0].isTrashed(), 'temp folder trashed');
    assert(!/SECRET|REFRESH|ACCESS|upload_id/.test(JSON.stringify(mocks.internals.logs)), 'log');
  });
}
{
  const { g, mocks } = loadProject();
  const r = g.runPhase5PublishTests();
  for (const t of r.results) results.push([t.passed, '[TestsPhase5Publish.gs] ' + t.name, t.error]);
  test('[TestsPhase5Publish.gs] properties restored, no secret in the log', () => {
    assert(![...mocks.internals.props.keys()].some((k) => /_YT_/.test(k)), 'properties');
    assert(g.YT_HTTP_OVERRIDE_ === null, 'override removed');
    assert(!/SECRET|REFRESH|ACCESS|upload_id/.test(JSON.stringify(mocks.internals.logs)), 'log');
  });
}
{
  const { g, mocks } = loadProject();
  mocks.internals.props.set('SCIPLORA_THREADS_TOKEN', 'KEEP');
  mocks.internals.props.set('SCIPLORA_THREADS_POST_REAL0000001', '{"video":"REAL0000001","state":"posted"}');
  for (const t of [...g.runPhase5ThreadsTests().results, ...g.runPhase5ThreadsTests2().results]) results.push([t.passed, '[TestsPhase5Threads.gs] ' + t.name, t.error]);
  test('[TestsPhase5Threads.gs] real token and records untouched, no triggers, no real mail, no secret in the log', () => {
    const th = [...mocks.internals.props].filter(([k]) => /THREADS/.test(k));
    assert(JSON.stringify(th) === JSON.stringify([['SCIPLORA_THREADS_TOKEN', 'KEEP'], ['SCIPLORA_THREADS_POST_REAL0000001', '{"video":"REAL0000001","state":"posted"}']]), JSON.stringify(th));
    assert(g.THREADS_HTTP_OVERRIDE_ === null && g.MAIL_SENDER_OVERRIDE_ === null, 'overrides removed');
    assert(mocks.internals.triggers.length === 0 && mocks.internals.mails.length === 0, 'triggers and mail');
    assert(!/THTOKEN|TYPED|KEEP/.test(JSON.stringify(mocks.internals.logs)), 'log');
    assert(!mocks.internals.isLockHeld(), 'lock released');
  });
}
{
  // The real UrlFetchApp and trigger path, against mocks.
  const { g, mocks } = loadProject();
  g.setupDatabase();
  const trig = mocks.internals.triggers;
  const names = () => trig.map((t) => t.getHandlerFunction()).sort().join();
  const calls = [];
  g.UrlFetchApp = { fetch(url, o) { calls.push({ url, o }); return { getResponseCode: () => 200, getContentText: () => '{"id":"1","username":"sciplora"}' }; } };
  mocks.internals.props.set('SCIPLORA_THREADS_TOKEN', 'SECRETTOKEN');
  mocks.internals.props.set('SCIPLORA_YT_CHANNEL', '{"id":"UC_x","title":"SciPlora"}');
  test('Threads: a new installation is off, without a trigger and without any request', () => {
    const s = g.getThreadsStatus().data;
    assert(s.enabled === false && s.triggerInstalled === false && trig.length === 0, JSON.stringify(s));
    assert(g.runThreadsJob().data.ran === false && calls.length === 0, 'no request');
  });
  test('Threads: turning on adds one 15-minute trigger and leaves the others alone', () => {
    g.setupTriggers();
    const r = g.setThreadsEnabled(true);
    assert(r.success, r.message);
    g.setThreadsEnabled(true);
    assert(names() === 'runDailyJobs,runThreadsJob,runWeeklyReport', names());
    assert(trig.find((t) => t.getHandlerFunction() === 'runThreadsJob').spec.everyMinutes === 15, 'every 15 minutes');
    assert(calls[0].url === 'https://graph.threads.com/v1.0/me?fields=id,username' && calls[0].o.headers.Authorization === 'Bearer SECRETTOKEN' && calls[0].o.muteHttpExceptions, 'request');
  });
  test('Threads: the daily and weekly buttons do not touch the Threads trigger', () => {
    g.setupTriggers(); g.removeTriggers();
    assert(names() === 'runThreadsJob', names());
  });
  test('Threads: a deleted trigger is repaired without moving the start date', () => {
    const cfg = JSON.parse(mocks.internals.props.get('SCIPLORA_THREADS_CONFIG'));
    cfg.enabledAt = '2026-01-01T00:00:00+07:00';
    mocks.internals.props.set('SCIPLORA_THREADS_CONFIG', JSON.stringify(cfg));
    trig.length = 0;
    assert(g.getThreadsStatus().data.triggerInstalled === false, 'reported');
    const s = g.setThreadsEnabled(true).data;
    assert(s.triggerInstalled && s.enabledAt === '2026-01-01T00:00:00+07:00', s.enabledAt);
  });
  test('Threads: turning off removes only the Threads trigger', () => {
    g.setupTriggers();
    assert(g.setThreadsEnabled(false).data.enabled === false, 'off');
    assert(names() === 'runDailyJobs,runWeeklyReport', names());
  });
  test('Threads: a network error never shows the address or the token', () => {
    g.UrlFetchApp = { fetch(url) { throw new Error('Address unavailable: ' + url + ' SECRETTOKEN'); } };
    const r = g.checkThreadsConnection();
    assert(!r.success && /No connection to Threads/.test(r.message), r.message);
    assert(!/SECRETTOKEN/.test(JSON.stringify([mocks.internals.logs, g.dbFindAll_('ACTIVITY_LOG')])), 'log');
  });
}
{
  const { g } = loadProject();
  g.setupDatabase();
  test('YouTube services not enabled: clear message, no crash', () => {
    assert(g.getYouTubeStatus().data.available === false, 'status');
    assert(/not enabled/.test(g.findYouTubeChannels().message), 'message');
  });
  test('real client calls the advanced services with the documented arguments', () => {
    const calls = [];
    g.YouTube = { PlaylistItems: { list: (...a) => { calls.push(a); return {}; } }, Channels: { list: (...a) => { calls.push(a); return { items: [] }; } }, Videos: { list: (...a) => { calls.push(a); return {}; } } };
    g.YouTubeAnalytics = { Reports: { query: (...a) => { calls.push(a); return {}; } } };
    const c = g.ytClient_();
    c.channels(); c.publicChannel({ forHandle: '@x' }); c.videos(['a', 'b']); c.uploads('UU1', ''); c.uploads('UU1', 'T2'); c.report({ ids: 'x' });
    assert(JSON.stringify(calls) === JSON.stringify([['id,snippet', { mine: true, maxResults: 50 }], ['id,snippet', { forHandle: '@x' }], ['id,snippet,statistics,contentDetails,status', { id: 'a,b' }], ['contentDetails', { playlistId: 'UU1', maxResults: 50 }], ['contentDetails', { playlistId: 'UU1', maxResults: 50, pageToken: 'T2' }], [{ ids: 'x' }]]), JSON.stringify(calls));
  });
}
test('manifest: YouTube access is read-only and the web app stays private', () => {
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'appsscript.json'), 'utf8'));
  const yt = man.oauthScopes.filter((s) => /youtube|yt-/.test(s));
  assert(yt.length === 2 && yt.every((s) => s.endsWith('.readonly')), yt.join());
  assert(man.oauthScopes.length === 8, 'no unplanned scope');
  assert(man.webapp.access === 'MYSELF', 'access');
});

test('Scripts.html uses no nested iframe (stays blank in the Apps Script sandbox)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'Scripts.html'), 'utf8');
  assert(!/<iframe|\.srcdoc\s*=/.test(src), 'nested iframe found');
});

/* ---------------- 1b3. Triggers and real MailApp path (mocks only) ---------------- */
{
  const { g, mocks } = loadProject();
  g.setupDatabase();
  const trig = mocks.internals.triggers;
  test('setupTriggers("daily") installs one daily trigger at daily_job_hour, Jakarta time', () => {
    const r = g.setupTriggers('daily');
    assert(r.success, r.message);
    assert(trig.length === 1 && trig[0].getHandlerFunction() === 'runDailyJobs', 'one daily trigger');
    assert(trig[0].spec.hour === 7 && trig[0].spec.everyDays === 1 && trig[0].spec.tz === 'Asia/Jakarta', JSON.stringify(trig[0].spec));
    assert(r.data.dailyInstalled === true && r.data.dailyHour === 7, 'status');
  });
  test('setupTriggers is idempotent and leaves foreign triggers alone', () => {
    g.ScriptApp.newTrigger('someOtherHandler').timeBased().everyDays(1).create();
    g.setupTriggers('daily');
    g.setupTriggers('daily');
    assert(trig.filter((t) => t.getHandlerFunction() === 'runDailyJobs').length === 1, 'still one daily trigger');
    assert(trig.filter((t) => t.getHandlerFunction() === 'runWeeklyReport').length === 0, 'daily only');
    assert(trig.filter((t) => t.getHandlerFunction() === 'someOtherHandler').length === 1, 'foreign trigger kept');
  });
  test('changing daily_job_hour moves the installed trigger', () => {
    const r = g.updateSetting('daily_job_hour', '6');
    assert(r.success && /moved to 06:00/.test(r.message), r.message);
    const d = trig.filter((t) => t.getHandlerFunction() === 'runDailyJobs');
    assert(d.length === 1 && d[0].spec.hour === 6, 'hour 6');
  });
  test('setupTriggers() installs daily + Monday weekly; weekly hour change moves it', () => {
    const r = g.setupTriggers();
    assert(r.success && /Monday/.test(r.message), r.message);
    const w = trig.filter((t) => t.getHandlerFunction() === 'runWeeklyReport');
    assert(w.length === 1 && w[0].spec.weekDay === 'MONDAY' && w[0].spec.hour === 8 && w[0].spec.tz === 'Asia/Jakarta', JSON.stringify(w[0] && w[0].spec));
    assert(trig.filter((t) => t.getHandlerFunction() === 'runDailyJobs').length === 1, 'still one daily');
    assert(r.data.weeklyInstalled === true && r.data.weeklyHour === 8, 'status');
    const u = g.updateSetting('weekly_report_hour', '9');
    assert(/Monday 09:00/.test(u.message), u.message);
    assert(trig.filter((t) => t.getHandlerFunction() === 'runWeeklyReport')[0].spec.hour === 9, 'moved');
    const rw = g.removeTriggers('weekly');
    assert(/1 trigger/.test(rw.message) && trig.filter((t) => t.getHandlerFunction() === 'runWeeklyReport').length === 0, rw.message);
    assert(trig.filter((t) => t.getHandlerFunction() === 'runDailyJobs').length === 1, 'daily kept');
    assert(/Use "daily"/.test(g.setupTriggers('hourly').message), 'bad kind refused');
  });
  test('removeTriggers removes only SciPlora triggers', () => {
    const r = g.removeTriggers();
    assert(r.success && /1 trigger/.test(r.message), r.message);
    assert(trig.length === 1 && trig[0].getHandlerFunction() === 'someOtherHandler', 'foreign kept');
    assert(g.updateSetting('daily_job_hour', '7').message === 'Setting saved.', 'no trigger to move');
    assert(g.getAutomationStatus().data.dailyInstalled === false, 'status off');
  });
  test('runDailyJobs sends through MailApp to the owner when no email is set', () => {
    const ep = g.createEpisode({ title: 'Pelangi' }).data;
    const today = g.toDateKey_(new Date()) + 'T23:30:00+07:00';
    g.createPublication({ episode_id: ep.episode_id, platform: 'TIKTOK', status: 'SCHEDULED', scheduled_at: today, caption: 'x' });
    mocks.internals.serviceUrl.value = 'https://script.google.com/macros/s/abc/exec';
    const r = g.runDailyJobs();
    assert(r.success && r.data.emailed, r.message);
    const m = mocks.internals.mails;
    assert(m.length === 1 && m[0].to === 'owner@example.com' && m[0].htmlBody && m[0].body, 'MailApp.sendEmail called once with html + text');
    assert(m[0].htmlBody.includes('https://script.google.com/macros/s/abc/exec'), 'dashboard link');
    const logs = g.dbFindAll_('ACTIVITY_LOG', { action: 'runDailyJobs' });
    assert(logs.length === 1 && !logs[0].description.includes('owner@example.com'), 'logged without the address');
  });
  test('runDailyJobs respects an exhausted mail quota', () => {
    const ep = g.createEpisode({ title: 'Petir' }).data;
    g.createPublication({ episode_id: ep.episode_id, platform: 'TIKTOK', status: 'SCHEDULED', scheduled_at: g.toDateKey_(new Date()) + 'T22:00:00+07:00' });
    mocks.internals.mailState.quota = 0;
    const r = g.runDailyJobs();
    assert(r.success && !r.data.emailed && /quota/.test(r.data.reason), JSON.stringify(r.data && r.data.reason));
    const row = g.dbFindAll_('SCHEDULE', { episode_id: ep.episode_id })[0];
    assert(row.notification_sent === false, 'not marked when not sent');
    mocks.internals.mailState.quota = 100;
    assert(g.runDailyJobs().data.emailed === true, 'sent once quota is back');
  });
  test('triggers and daily job refuse before setup', () => {
    const fresh = loadProject().g;
    assert(/not initialized/.test(fresh.setupTriggers().message), 'setupTriggers');
    assert(/not initialized/.test(fresh.runDailyJobs().message), 'runDailyJobs');
  });
}

/* ---------------- 1c. Web app entry point ---------------- */
{
  const { g } = loadProject();
  test('doGet() renders Index with Styles and Scripts inlined', () => {
    const out = g.doGet();
    const html = out.getContent();
    assert(out.getTitle() === 'SciPlora Command Center', 'title');
    assert(/width=device-width/.test(out.meta.viewport || ''), 'viewport meta');
    assert(!/<\?/.test(html), 'no unevaluated scriptlets');
    assert(html.includes('--color-dark-teal') && html.includes('google.script.run'), 'styles and scripts inlined');
  });
  test('API before setup returns a clear error (dashboard shows setup message)', () => {
    const r = g.getAppBootstrap();
    assert(r.success === false && /not initialized/.test(r.message), JSON.stringify(r));
  });
}

/* ---------------- 2. Integration: public setup flow ---------------- */
{
  const { g, mocks } = loadProject();
  const { props, files, folders } = mocks.internals;

  test('getDatabase_ fails clearly before setup', () => {
    const res = g.verifyDatabase();
    assert(res.success === false && /not initialized/.test(res.message), JSON.stringify(res));
  });

  let first;
  test('setupDatabase() first run creates folder, spreadsheet, sheets, settings', () => {
    first = g.setupDatabase();
    assert(first.success, first.message);
    assert(first.data.spreadsheetCreated && first.data.rootFolderCreated, 'created flags');
    assert(props.get('SCIPLORA_DB_ID') === first.data.spreadsheetId, 'DB id stored in Script Properties');
    assert(props.get('SCIPLORA_ROOT_FOLDER_ID') === first.data.rootFolderId, 'folder id stored');
    const file = files.get(first.data.spreadsheetId);
    assert(file.parent && file.parent.getId() === first.data.rootFolderId, 'spreadsheet moved into root folder');
    const ss = file.ss;
    assert(ss.getSheets().map((s) => s.getName()).join() === g.SHEET_ORDER.join(), 'sheet order: ' + ss.getSheets().map((s) => s.getName()));
    assert(ss.getSpreadsheetTimeZone() === 'Asia/Jakarta', 'spreadsheet timezone set');
    assert(first.data.settingsAdded.length === g.DEFAULT_SETTINGS.length, 'settings seeded');
    assert(g.getSetting_('drive_root_folder_id') === first.data.rootFolderId, 'root folder id saved in SETTINGS');
  });

  test('verifyDatabase() reports healthy after setup', () => {
    const v = g.verifyDatabase();
    assert(v.success && v.data.healthy, JSON.stringify(v.data && v.data.issues));
  });

  test('setupDatabase() second run is idempotent and keeps data', () => {
    const ep = g.dbInsert_('EPISODES', { episode_number: 1, title: 'Air Mengalir', status: 'IDEA' });
    g.setSetting_('brand_tagline', 'Changed by user');
    const foldersBefore = folders.size, filesBefore = files.size;
    const second = g.setupDatabase();
    assert(second.success, second.message);
    assert(!second.data.spreadsheetCreated && !second.data.rootFolderCreated, 'nothing recreated');
    assert(second.data.spreadsheetId === first.data.spreadsheetId, 'same spreadsheet');
    assert(folders.size === foldersBefore && files.size === filesBefore, 'no new Drive items');
    assert(second.data.settingsAdded.length === 0, 'no settings re-added');
    assert(Object.values(second.data.sheets).every((s) => s.status === 'ok'), JSON.stringify(second.data.sheets));
    assert(g.dbFindById_('EPISODES', ep.episode_id).title === 'Air Mengalir', 'episode kept');
    assert(g.getSetting_('brand_tagline') === 'Changed by user', 'user setting kept');
  });

  test('setupDatabase() recreates a deleted sheet without touching others', () => {
    const ss = files.get(first.data.spreadsheetId).ss;
    ss.deleteSheet(ss.getSheetByName('IDEAS'));
    assert(g.verifyDatabase().data.healthy === false, 'verify detects missing sheet');
    const res = g.setupDatabase();
    assert(res.success && res.data.sheets.IDEAS.status === 'created', JSON.stringify(res.data && res.data.sheets.IDEAS));
    assert(g.dbFindAll_('EPISODES').length === 1, 'episodes intact');
  });

  test('setupDatabase() logs SUCCESS entries to ACTIVITY_LOG', () => {
    const logs = g.dbFindAll_('ACTIVITY_LOG', { action: 'setupDatabase', result: 'SUCCESS' });
    assert(logs.length === 3, 'three successful setup runs logged, got ' + logs.length);
  });

  test('getSystemHealth() returns status without creating anything', () => {
    const before = files.size;
    const h = g.getSystemHealth();
    assert(h.success && h.data.databaseConfigured && h.data.rootFolderAccessible && h.data.database.healthy, JSON.stringify(h));
    assert(files.size === before, 'no files created');
  });

  test('setupDatabase() reports header mismatch instead of overwriting', () => {
    const ss = files.get(first.data.spreadsheetId).ss;
    ss.getSheetByName('SCHEDULE').getRange(1, 3).setValue('plataform');
    const res = g.setupDatabase();
    assert(res.success === false && /SCHEDULE/.test(res.message), JSON.stringify(res));
    assert(ss.getSheetByName('SCHEDULE').getRange(1, 3).getValue() === 'plataform', 'left unchanged');
    const fail = g.dbFindAll_('ACTIVITY_LOG', { action: 'setupDatabase', result: 'FAILURE' });
    assert(fail.length === 1, 'failure logged once');
    ss.getSheetByName('SCHEDULE').getRange(1, 3).setValue('platform');
  });

  test('trashed root folder is reported, not silently replaced', () => {
    folders.get(first.data.rootFolderId).setTrashed(true);
    const res = g.setupDatabase();
    assert(res.success === false && /trash/.test(res.message), JSON.stringify(res));
    folders.get(first.data.rootFolderId).setTrashed(false);
  });
}

/* ---------------- 3. Integration: adopting existing Drive items ---------------- */
{
  const { g, mocks } = loadProject();
  test('setup adopts one pre-existing folder and spreadsheet by name', () => {
    const folder = mocks.globals.DriveApp.createFolder('SCIPLORA_COMMAND_CENTER');
    const ss = mocks.globals.SpreadsheetApp.create('SCIPLORA_DATABASE');
    const res = g.setupDatabase();
    assert(res.success, res.message);
    assert(res.data.rootFolderId === folder.getId() && !res.data.rootFolderCreated, 'adopted folder');
    assert(res.data.spreadsheetId === ss.getId() && !res.data.spreadsheetCreated, 'adopted spreadsheet');
  });
}
{
  const { g, mocks } = loadProject();
  test('setup refuses to guess between duplicate spreadsheets', () => {
    mocks.globals.SpreadsheetApp.create('SCIPLORA_DATABASE');
    mocks.globals.SpreadsheetApp.create('SCIPLORA_DATABASE');
    const res = g.setupDatabase();
    assert(res.success === false && /Found 2 spreadsheets/.test(res.message), JSON.stringify(res));
  });
}

/* ---------------- 4. Utilities ---------------- */
{
  const { g } = loadProject();
  test('toIso_ formats in Asia/Jakarta with +07:00', () => {
    const iso = g.toIso_(new Date('2026-12-11T00:30:00Z'));
    assert(iso === '2026-12-11T07:30:00+07:00', iso);
  });
  test('parseDate_ handles offsets, Z, local time and rejects junk', () => {
    assert(g.toIso_(g.parseDate_('2026-12-11T10:00:00Z')) === '2026-12-11T17:00:00+07:00', 'Z');
    assert(g.toIso_(g.parseDate_('2026-12-11 08:15')) === '2026-12-11T08:15:00+07:00', 'local');
    assert(g.toIso_(g.parseDate_('2026-12-11')) === '2026-12-11T00:00:00+07:00', 'date only');
    assert(g.parseDate_('2026-13-01') === null, 'bad month');
    assert(g.parseDate_('2026-02-30') === null, 'bad day');
    assert(g.parseDate_('hello') === null, 'junk');
  });
  test('generateId_ produces unique prefixed IDs', () => {
    const ids = new Set();
    for (let i = 0; i < 2000; i++) ids.add(g.generateId_('EP'));
    assert(ids.size === 2000 && [...ids].every((id) => /^EP-[0-9A-F]{8}$/.test(id)), 'unique & formatted');
  });
}

/* ---------------- report ---------------- */
let passed = 0;
for (const [ok, name, err] of results) {
  if (ok) passed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '\n      -> ' + err : ''}`);
}
console.log(`\n${passed}/${results.length} tests passed.`);
process.exit(passed === results.length ? 0 : 1);
