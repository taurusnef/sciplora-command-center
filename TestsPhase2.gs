/**
 * TestsPhase2.gs — Phase 2 test suite (automation).
 * -----------------------------------------------------------------------------
 * runPhase2Tests() is safe to run on the real project:
 *   - data goes to a TEMPORARY spreadsheet (trashed afterwards),
 *   - Drive folders and files go to a TEMPORARY folder (trashed afterwards),
 *   - emails are captured, never sent (MAIL_SENDER_OVERRIDE_),
 *   - no triggers are created (trigger code is tested locally with mocks),
 *   - the "last daily run" Script Property is restored afterwards.
 * Locally: node tests/run-tests.js
 */

function runPhase2Tests() {
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
  var tmp = SpreadsheetApp.create('SCIPLORA_TEST_P2_' + stamp);
  var tmpFolder = DriveApp.createFolder('SCIPLORA_TEST_P2_DRIVE_' + stamp);
  var props = PropertiesService.getScriptProperties();
  var prevLastRun = props.getProperty(PROP_LAST_DAILY_RUN);
  var prev = { db: DB_OVERRIDE_, drive: DRIVE_ROOT_OVERRIDE_, mail: MAIL_SENDER_OVERRIDE_ };
  DB_OVERRIDE_ = tmp;
  DRIVE_ROOT_OVERRIDE_ = tmpFolder;
  P2_.mails = [];
  MAIL_SENDER_OVERRIDE_ = function (to, subject, html, text) { P2_.mails.push({ to: to, subject: subject, html: html, text: text }); };
  var results = [];
  try {
    setupSchema_(tmp);
    seedDefaultSettings_();
    setSetting_('notification_email', 'reminders@example.com');
    PHASE2_TESTS_.forEach(function (t) {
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
    if (prevLastRun === null) props.deleteProperty(PROP_LAST_DAILY_RUN); else props.setProperty(PROP_LAST_DAILY_RUN, prevLastRun);
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
    try { tmpFolder.setTrashed(true); } catch (e) { /* ignore */ }
  }
  var passed = results.filter(function (r) { return r.passed; }).length;
  results.forEach(function (r) {
    console.log((r.passed ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '  -> ' + r.error : ''));
  });
  console.log(passed + '/' + results.length + ' Phase 2 tests passed.');
  return { passed: passed, total: results.length, results: results };
}

var P2_ = {}; // shared state between tests

/** Subfolder of an episode folder by name (asserts it exists once). */
function p2Sub_(folder, name) {
  var list = childFoldersNamed_(folder, name);
  assertEq_(list.length, 1, 'one subfolder ' + name);
  return list[0];
}

/** Today at 23:00 Jakarta time (still "today" for the reminder whenever the test runs). */
function p2TodayAt_(hhmm) {
  return toDateKey_(new Date()) + 'T' + (hhmm || '23:00') + ':00+07:00';
}

var PHASE2_TESTS_ = [

  ['AUTO-01: approve creates folder, 7 subfolders and production record', function () {
    var ep = okData_(createEpisode({ title: 'Kenapa Langit Biru?', topic: 'Cahaya matahari', category: 'Langit' }));
    P2_.ep1 = ep.episode_id;
    var ap = okData_(approveEpisode(ep.episode_id), 'approve');
    assertEq_(ap.status, 'APPROVED', 'status');
    assert_(ap.drive_folder_id, 'folder id stored');
    assertEq_(ap.folderCreated, true, 'created');
    var folder = DriveApp.getFolderById(ap.drive_folder_id);
    assertEq_(folder.getName(), 'EP001_Kenapa Langit Biru', 'folder name (no "?")');
    CONFIG.EPISODE_SUBFOLDERS.forEach(function (n) { p2Sub_(folder, n); });
    var prod = dbFindAll_('PRODUCTION', { episode_id: ep.episode_id });
    assertEq_(prod.length, 1, 'production row');
    assertEq_(prod[0].script_status, 'PENDING', 'steps pending');
    assertEq_(dbFindAll_('ACTIVITY_LOG', { action: 'createEpisodeFolder', entity_id: ep.episode_id }).length, 1, 'folder logged');
    assertEq_(okData_(getEpisodeById(ep.episode_id)).driveFolderUrl.indexOf('https://drive.google.com/drive/folders/'), 0, 'detail URL');
  }],

  ['AUTO-01: no duplicate folders; missing subfolder repaired', function () {
    var ep = dbFindById_('EPISODES', P2_.ep1);
    var folder = DriveApp.getFolderById(ep.drive_folder_id);
    p2Sub_(folder, '03_Assets').setTrashed(true);
    var r = okData_(createEpisodeFolder(P2_.ep1), 'repair');
    assertEq_(r.created, false, 'not recreated');
    assertEq_(r.subfoldersCreated.join(','), '03_Assets', 'only missing subfolder added');
    assertEq_(findEpisodeFolders_(DRIVE_ROOT_OVERRIDE_, 'EP001').length, 1, 'still one folder');
    var again = okData_(createEpisodeFolder(P2_.ep1));
    assertEq_(again.subfoldersCreated.length, 0, 'idempotent');
  }],

  ['AUTO-01: an existing EP### folder is reused; two are refused', function () {
    var ep = okData_(createEpisode({ title: 'Air Menguap' }));
    P2_.ep2 = ep.episode_id;
    var manual = DRIVE_ROOT_OVERRIDE_.createFolder('EP002_Air Menguap (lama)');
    var r = okData_(createEpisodeFolder(ep.episode_id));
    assertEq_(r.adopted, true, 'adopted');
    assertEq_(r.drive_folder_id, manual.getId(), 'same folder');
    assertEq_(r.subfoldersCreated.length, 7, 'subfolders added');
    var ep3 = okData_(createEpisode({ title: 'Bayangan' }));
    DRIVE_ROOT_OVERRIDE_.createFolder('EP003_a');
    DRIVE_ROOT_OVERRIDE_.createFolder('EP003_b');
    failMsg_(createEpisodeFolder(ep3.episode_id), /Found 2 Drive folders for EP003/);
    failMsg_(approveEpisode(ep3.episode_id), /Found 2 Drive folders/);
    assertEq_(dbFindById_('EPISODES', ep3.episode_id).status, 'IDEA', 'status unchanged when Drive fails');
    okData_(updateEpisode(ep3.episode_id, { status: 'REJECTED' }));
    failMsg_(createEpisodeFolder(ep3.episode_id), /Rejected/);
  }],

  ['AUTO-01: Drive error leaves the episode unchanged', function () {
    var ep = okData_(createEpisode({ title: 'Magnet' }));
    var real = DRIVE_ROOT_OVERRIDE_;
    DRIVE_ROOT_OVERRIDE_ = { getName: function () { return 'broken'; }, getFolders: function () { throw new Error('Drive unavailable'); } };
    try {
      failMsg_(approveEpisode(ep.episode_id), /Drive unavailable/);
    } finally {
      DRIVE_ROOT_OVERRIDE_ = real;
    }
    var after = dbFindById_('EPISODES', ep.episode_id);
    assertEq_(after.status, 'IDEA', 'status');
    assertEq_(after.drive_folder_id, '', 'no folder id');
    assertEq_(dbFindAll_('PRODUCTION', { episode_id: ep.episode_id }).length, 0, 'no production row');
    okData_(deleteEpisode(ep.episode_id));
  }],

  ['AUTO-02: generates 4 Indonesian drafts within platform limits', function () {
    okData_(updateEpisode(P2_.ep1, { hook: 'Pernah lihat langit sore jadi oranye', description: 'Cahaya matahari terdiri dari banyak warna. Warna biru paling mudah tersebar oleh udara, jadi langit tampak biru.' }));
    var r = okData_(generateCaptions(P2_.ep1), 'generate');
    assertEq_(r.created.length, 4, 'four created');
    assertEq_(r.captions.length, 4, 'four stored');
    r.captions.forEach(function (c) {
      var lim = CAPTION_LIMITS[c.platform];
      assert_(c.title && c.description && c.cta, c.platform + ' fields filled');
      assert_(c.title.length <= lim.title, c.platform + ' title length');
      assert_(composeCaptionText_(c).length <= lim.text, c.platform + ' total length');
      assert_(c.hashtags.split(' ').length <= lim.hashtags, c.platform + ' hashtag count');
      assert_(c.hashtags.indexOf('#SciPlora') !== -1, c.platform + ' default hashtags');
      assert_(c.hashtags.indexOf('#CahayaMatahari') !== -1, c.platform + ' topic hashtag');
      assert_(c.cta.indexOf('Phoebe') !== -1, c.platform + ' brand CTA / mascot');
    });
    var yt = r.captions.filter(function (c) { return c.platform === 'YOUTUBE'; })[0];
    assertEq_(yt.title, 'Kenapa Langit Biru? | Sains Seru bersama Phoebe', 'YouTube title');
    assert_(yt.description.indexOf('Pernah lihat langit sore jadi oranye.') === 0, 'hook first, punctuated');
    assert_(yt.hashtags.indexOf('#Shorts') !== -1, 'YouTube hashtags');
    var tt = r.captions.filter(function (c) { return c.platform === 'TIKTOK'; })[0];
    assert_(tt.description.length < 220, 'TikTok stays short');
    var again = okData_(generateCaptions(P2_.ep1));
    assertEq_(JSON.stringify(again.captions.map(function (c) { return c.description; }).sort()),
      JSON.stringify(r.captions.map(function (c) { return c.description; }).sort()), 'deterministic');
  }],

  ['AUTO-02: existing drafts kept unless overwrite is requested', function () {
    var ig = dbFindAll_('CAPTIONS', { episode_id: P2_.ep1, platform: 'INSTAGRAM' })[0];
    okData_(updateCaption(ig.caption_id, { title: 'Judul buatan saya' }));
    var keep = okData_(generateCaptions(P2_.ep1));
    assertEq_(keep.skipped.length, 4, 'all kept');
    assertEq_(dbFindById_('CAPTIONS', ig.caption_id).title, 'Judul buatan saya', 'edit preserved');
    var over = okData_(generateCaptions(P2_.ep1, { overwrite: true, platforms: ['INSTAGRAM'] }));
    assertEq_(over.updated.join(','), 'INSTAGRAM', 'only IG regenerated');
    assert_(dbFindById_('CAPTIONS', ig.caption_id).title !== 'Judul buatan saya', 'regenerated');
    assertEq_(dbFindAll_('CAPTIONS', { episode_id: P2_.ep1 }).length, 4, 'no duplicates');
    failMsg_(generateCaptions(P2_.ep1, { platforms: ['MYSPACE'] }), /Unknown platform/);
    failMsg_(generateCaptions('EP-NOPE0000'), /not found/);
  }],

  ['AUTO-02: updateCaption validates limits and hashtags', function () {
    var tt = dbFindAll_('CAPTIONS', { episode_id: P2_.ep1, platform: 'TIKTOK' })[0];
    var saved = okData_(updateCaption(tt.caption_id, { hashtags: '#Sains  #sains #Anak', episode_id: 'EP-HACK', platform: 'YOUTUBE' }));
    assertEq_(saved.hashtags, '#Sains #Anak', 'normalized');
    assertEq_(saved.platform, 'TIKTOK', 'platform immutable');
    assertEq_(saved.episode_id, P2_.ep1, 'episode immutable');
    var eleven = []; for (var i = 1; i <= 11; i++) eleven.push('#t' + i);
    failMsg_(updateCaption(tt.caption_id, { hashtags: eleven.join(' ') }), /at most 10 hashtags/);
    failMsg_(updateCaption(tt.caption_id, { title: new Array(152).join('a') }), /Title must be at most 150/);
    failMsg_(updateCaption(tt.caption_id, { title: '' }), /Title cannot be empty/);
    failMsg_(updateCaption(tt.caption_id, { hashtags: 'no-hash' }), /must start with #/);
    failMsg_(updateCaption(tt.caption_id, {}), /Nothing to update/);
  }],

  ['AUTO-03: derived status table', function () {
    var base = function (o) {
      var r = {};
      PRODUCTION_STEPS.forEach(function (s) { r[s.field] = 'PENDING'; });
      Object.keys(o).forEach(function (k) { r[k + '_status'] = o[k]; });
      return r;
    };
    assertEq_(derivedProductionStatus_(base({})), 'APPROVED', 'nothing done');
    assertEq_(derivedProductionStatus_(base({ script: 'DONE' })), 'SCRIPT READY', 'script');
    assertEq_(derivedProductionStatus_(base({ script: 'DONE', voiceover: 'DONE', assets: 'DONE' })), 'ASSET READY', 'prepared');
    assertEq_(derivedProductionStatus_(base({ script: 'DONE', voiceover: 'DONE', assets: 'DONE', animation: 'IN_PROGRESS' })), 'ANIMATION', 'animating');
    assertEq_(derivedProductionStatus_(base({ script: 'DONE', voiceover: 'DONE', assets: 'DONE', animation: 'DONE', render: 'IN_PROGRESS' })), 'RENDERING', 'rendering');
    assertEq_(derivedProductionStatus_(base({ render: 'DONE' })), 'REVIEW', 'rendered');
    var all = {}; PRODUCTION_STEPS.forEach(function (s) { all[s.field.replace('_status', '')] = 'DONE'; });
    assertEq_(derivedProductionStatus_(base(all)), 'READY TO PUBLISH', 'all done');
  }],

  ['AUTO-03: checklist moves status forward only, and logs it', function () {
    var r = okData_(updateProductionChecklist(P2_.ep1, { script_status: 'DONE' }));
    assertEq_(r.statusChange.to, 'SCRIPT READY', 'change reported');
    assertEq_(dbFindById_('EPISODES', P2_.ep1).status, 'SCRIPT READY', 'stored');
    okData_(updateProductionChecklist(P2_.ep1, { voiceover_status: 'DONE', assets_status: 'DONE', animation_status: 'IN_PROGRESS' }));
    assertEq_(dbFindById_('EPISODES', P2_.ep1).status, 'ANIMATION', 'animation');
    var back = okData_(updateProductionChecklist(P2_.ep1, { script_status: 'IN_PROGRESS' }));
    assertEq_(back.statusChange, null, 'no change when a step is undone');
    assertEq_(dbFindById_('EPISODES', P2_.ep1).status, 'ANIMATION', 'never backwards');
    var all = {}; PRODUCTION_STEPS.forEach(function (s) { all[s.field] = 'DONE'; });
    okData_(updateProductionChecklist(P2_.ep1, all));
    assertEq_(dbFindById_('EPISODES', P2_.ep1).status, 'READY TO PUBLISH', 'all done');
    assert_(dbFindAll_('ACTIVITY_LOG', { action: 'productionMonitor', entity_id: P2_.ep1 }).length >= 3, 'monitor logged');
  }],

  ['AUTO-03: IDEA, ON HOLD and disabled setting are left alone', function () {
    var idea = okData_(createEpisode({ title: 'Ide Baru' }));
    var r = okData_(updateProductionChecklist(idea.episode_id, { script_status: 'DONE' }));
    assertEq_(r.statusChange, null, 'IDEA untouched');
    assertEq_(dbFindById_('EPISODES', idea.episode_id).status, 'IDEA', 'still IDEA');
    okData_(updateEpisode(P2_.ep2, { status: 'ON HOLD' }));
    okData_(updateProductionChecklist(P2_.ep2, { script_status: 'DONE' }));
    assertEq_(dbFindById_('EPISODES', P2_.ep2).status, 'ON HOLD', 'ON HOLD untouched');
    okData_(updateEpisode(P2_.ep2, { status: 'APPROVED' }));
    okData_(updateSetting('production_auto_status', 'false'));
    okData_(updateProductionChecklist(P2_.ep2, { voiceover_status: 'DONE' }));
    assertEq_(dbFindById_('EPISODES', P2_.ep2).status, 'APPROVED', 'disabled');
    failMsg_(updateSetting('production_auto_status', 'maybe'), /one of: true, false/);
    okData_(updateSetting('production_auto_status', 'true'));
  }],

  ['SCHEDULE follows publication date and status', function () {
    var made = okData_(createPublicationsForEpisode(P2_.ep1));
    assertEq_(made.length, 4, 'records');
    assertEq_(dbFindAll_('SCHEDULE').length, 0, 'no rows for undated drafts');
    var yt = made.filter(function (p) { return p.platform === 'YOUTUBE'; })[0];
    P2_.ytPub = yt.publication_id;
    okData_(updatePublication(yt.publication_id, { status: 'SCHEDULED', scheduled_at: isoInDays_(3) }));
    var rows = dbFindAll_('SCHEDULE', { episode_id: P2_.ep1, platform: 'YOUTUBE' });
    assertEq_(rows.length, 1, 'row created');
    assertEq_(rows[0].status, 'PENDING', 'pending');
    assertEq_(rows[0].notification_sent, false, 'not notified');
    okData_(updatePublication(yt.publication_id, { scheduled_at: isoInDays_(4) }));
    rows = dbFindAll_('SCHEDULE', { episode_id: P2_.ep1, platform: 'YOUTUBE' });
    assertEq_(rows.length, 2, 'new row after reschedule');
    assertEq_(rows.filter(function (r) { return r.status === 'CANCELLED'; }).length, 1, 'old row cancelled');
    okData_(markAsPublished(yt.publication_id, 'https://youtube.com/shorts/abc'));
    rows = dbFindAll_('SCHEDULE', { episode_id: P2_.ep1, platform: 'YOUTUBE' });
    assertEq_(rows.filter(function (r) { return r.status === 'DONE'; }).length, 1, 'published → DONE');
    var tt = made.filter(function (p) { return p.platform === 'TIKTOK'; })[0];
    okData_(updatePublication(tt.publication_id, { status: 'READY', scheduled_at: isoInDays_(5) }));
    okData_(updatePublication(tt.publication_id, { status: 'CANCELLED' }));
    var ttRows = dbFindAll_('SCHEDULE', { episode_id: P2_.ep1, platform: 'TIKTOK' });
    assertEq_(ttRows.length === 1 && ttRows[0].status, 'CANCELLED', 'cancelled');
    assertEq_(syncAllSchedules_().created, 0, 'repair pass creates nothing new');
  }],

  ['AUTO-05: Drive validator finds missing files and bad names', function () {
    var ep = dbFindById_('EPISODES', P2_.ep1);
    var rep = inspectEpisodeFolder_(ep);
    assertEq_(rep.exists, true, 'exists');
    assert_(rep.issues.some(function (i) { return /rendered video/.test(i); }), 'video missing is an issue');
    assert_(rep.issues.some(function (i) { return /cover image/.test(i); }), 'cover missing is an issue');
    assert_(rep.warnings.some(function (i) { return /voice-over/.test(i); }), 'voice-over missing is a warning');
    var folder = DriveApp.getFolderById(ep.drive_folder_id);
    P2_.video = p2Sub_(folder, '05_Render').createFile('EP001_final.mp4', 'test', 'video/mp4');
    p2Sub_(folder, '06_Cover').createFile('EP001_cover.png', 'test', 'image/png');
    p2Sub_(folder, '01_Script').createFile('naskah.txt', 'test', 'text/plain');
    rep = inspectEpisodeFolder_(ep);
    assertEq_(rep.issues.length, 0, 'no issues: ' + rep.issues.join(' | '));
    assertEq_(rep.files.video.name, 'EP001_final.mp4', 'video found');
    assert_(rep.warnings.some(function (w) { return /naskah\.txt/.test(w); }), 'naming warning');
    assertEq_(inspectEpisodeFolder_({ episode_number: 9, drive_folder_id: '' }).issues.length, 1, 'no folder reported');
  }],

  ['AUTO-05: validateReadyToPublish reports per platform', function () {
    var r = okData_(validateReadyToPublish(P2_.ep1));
    var rep = r.episodes[0];
    // Drafts and Drive files exist, so nothing blocks yet; the gaps are warnings.
    assertEq_(rep.ready, true, 'no blocking issue');
    var warnBefore = rep.platforms.reduce(function (n, p) { return n + p.warnings.length; }, 0);
    var ig = rep.platforms.filter(function (p) { return p.platform === 'INSTAGRAM'; })[0];
    assert_(ig.warnings.some(function (w) { return /only in the draft/.test(w); }), 'draft-only caption warned');
    assert_(ig.warnings.some(function (w) { return /rendered file found/.test(w); }), 'Drive video noticed');
    var yt = rep.platforms.filter(function (p) { return p.platform === 'YOUTUBE'; })[0];
    assertEq_(yt.issues.length + yt.warnings.length, 0, 'published platform not checked');
    var tt = rep.platforms.filter(function (p) { return p.platform === 'TIKTOK'; })[0];
    assertEq_(tt.status, 'CANCELLED', 'cancelled skipped');
    var fb = dbFindAll_('PUBLISHING', { episode_id: P2_.ep1, platform: 'FACEBOOK' })[0];
    var igRec = dbFindAll_('PUBLISHING', { episode_id: P2_.ep1, platform: 'INSTAGRAM' })[0];
    [fb, igRec].forEach(function (p) {
      okData_(updatePublication(p.publication_id, { caption: 'Caption siap', hashtags: '#SciPlora', video_url: P2_.video.getUrl(), scheduled_at: isoInDays_(2) }));
    });
    rep = okData_(validateReadyToPublish(P2_.ep1)).episodes[0];
    assertEq_(rep.ready, true, 'ready: ' + JSON.stringify(rep.platforms.map(function (p) { return p.issues; })));
    var warnAfter = rep.platforms.reduce(function (n, p) { return n + p.warnings.length; }, 0);
    assert_(warnAfter < warnBefore, 'filled records clear warnings (' + warnBefore + ' → ' + warnAfter + ')');
    var noRecord = okData_(validateReadyToPublish(P2_.ep2)).episodes[0];
    assert_(noRecord.platforms.every(function (p) { return /No publication record/.test(p.issues[0]); }), 'missing records block');
    assertEq_(noRecord.ready, false, 'episode without records is blocked');
    P2_.video.setTrashed(true);
    rep = okData_(validateReadyToPublish(P2_.ep1)).episodes[0];
    assertEq_(rep.ready, false, 'trashed video blocks');
    assert_(rep.platforms.some(function (p) { return p.issues.some(function (i) { return /in the trash/.test(i); }); }), 'trash reported');
    P2_.video.setTrashed(false);
    var all = okData_(validateReadyToPublish());
    assert_(all.episodes.some(function (e) { return e.episode_id === P2_.ep1; }), 'READY TO PUBLISH episode included');
    failMsg_(validateReadyToPublish('EP-NOPE0000'), /not found/);
    assertEq_(checkLink_('https://example.com/v.mp4').verified, false, 'external link not opened');
  }],

  ['AUTO-04: preview sends nothing; reminder emails once', function () {
    var ep = okData_(createEpisode({ title: 'Gelembung <b>Sabun</b>' }));
    var pub = okData_(createPublication({ episode_id: ep.episode_id, platform: 'INSTAGRAM', status: 'SCHEDULED', scheduled_at: p2TodayAt_('23:00') }));
    var late = okData_(createPublication({ episode_id: ep.episode_id, platform: 'FACEBOOK', status: 'READY', scheduled_at: isoInDays_(-2) }));
    P2_.mails.length = 0;
    var prev = okData_(previewDailyReminder());
    assertEq_(prev.today.length, 1, 'one today');
    assertEq_(prev.newCount, 1, 'one new');
    assertEq_(prev.overdueTotal, 1, 'one overdue');
    assert_(prev.today[0].issues.some(function (i) { return /Caption is missing/.test(i); }), 'caption problem found');
    assert_(prev.today[0].issues.some(function (i) { return /No video/.test(i); }), 'video problem found');
    assertEq_(P2_.mails.length, 0, 'preview sends nothing');
    var run = okData_(runDailyJobs());
    assertEq_(run.emailed, true, 'emailed');
    assertEq_(P2_.mails.length, 1, 'one email');
    var mail = P2_.mails[0];
    assertEq_(mail.to, 'reminders@example.com', 'recipient from settings');
    assert_(mail.html.indexOf('&lt;b&gt;Sabun&lt;/b&gt;') !== -1 && mail.html.indexOf('<b>Sabun</b>') === -1, 'title escaped');
    assert_(/1 publication\(s\) today/.test(mail.subject) && /need attention/.test(mail.subject), 'subject');
    assert_(mail.text.indexOf('Overdue (1)') !== -1, 'overdue in text');
    var row = dbFindAll_('SCHEDULE', { episode_id: ep.episode_id, platform: 'INSTAGRAM' })[0];
    assertEq_(row.notification_sent, true, 'marked');
    assertEq_(row.status, 'NOTIFIED', 'status NOTIFIED');
    var second = okData_(runDailyJobs());
    assertEq_(second.emailed, false, 'second run');
    assertEq_(P2_.mails.length, 1, 'no duplicate email');
    var last = JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP_LAST_DAILY_RUN));
    assertEq_(last.emailed, false, 'last run stored');
    okData_(markAsPublished(pub.publication_id, 'https://instagram.com/reel/x'));
    okData_(updatePublication(late.publication_id, { status: 'CANCELLED' }));
    var none = okData_(previewDailyReminder());
    assertEq_(none.today.length, 0, 'published items leave the reminder');
    assertEq_(none.overdueTotal, 0, 'cancelled items leave overdue');
  }],

  ['new Phase 2 responses are JSON-safe', function () {
    [validateReadyToPublish(), previewDailyReminder(), generateCaptions(P2_.ep1), createEpisodeFolder(P2_.ep1), getEpisodeById(P2_.ep1)]
      .forEach(function (res, i) {
        assert_(res.success, 'call ' + i + ': ' + res.message);
        var walk = function (v, path) {
          if (v === null || v === undefined || ['string', 'number', 'boolean'].indexOf(typeof v) !== -1) return;
          if (typeof v === 'function') throw new Error('function at ' + path);
          if (Object.prototype.toString.call(v) === '[object Date]') throw new Error('Date at ' + path);
          Object.keys(v).forEach(function (k) { walk(v[k], path + '.' + k); });
        };
        walk(res, 'response' + i);
      });
  }]
];
