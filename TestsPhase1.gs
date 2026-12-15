/**
 * TestsPhase1.gs — Phase 1 backend test suite (dashboard API).
 * -----------------------------------------------------------------------------
 * runPhase1Tests() runs against a TEMPORARY spreadsheet (never the real
 * database) and moves it to the Drive trash afterwards. It calls the PUBLIC
 * API functions exactly as the dashboard does and checks the
 * { success, data, message } responses.
 * Locally: node tests/run-tests.js
 */

function runPhase1Tests() {
  var tmp = SpreadsheetApp.create('SCIPLORA_TEST_P1_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss'));
  var prevOverride = DB_OVERRIDE_;
  DB_OVERRIDE_ = tmp;
  // Phase 2: approveEpisode creates Drive folders. Use a temporary folder so
  // the tests never write into the real SCIPLORA_COMMAND_CENTER folder.
  var tmpFolder = DriveApp.createFolder('SCIPLORA_TEST_P1_DRIVE_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss'));
  var prevDrive = DRIVE_ROOT_OVERRIDE_;
  DRIVE_ROOT_OVERRIDE_ = tmpFolder;
  var results = [];
  try {
    setupSchema_(tmp);
    seedDefaultSettings_();
    // These tests check Phase 1 behaviour; the Phase 2 production monitor is
    // covered by TestsPhase2.gs.
    setSetting_('production_auto_status', 'false');
    PHASE1_TESTS_.forEach(function (t) {
      try {
        t[1](tmp);
        results.push({ name: t[0], passed: true });
      } catch (e) {
        results.push({ name: t[0], passed: false, error: e.message });
      }
    });
  } finally {
    DB_OVERRIDE_ = prevOverride;
    DRIVE_ROOT_OVERRIDE_ = prevDrive;
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
    try { tmpFolder.setTrashed(true); } catch (e) { /* ignore */ }
  }
  var passed = results.filter(function (r) { return r.passed; }).length;
  results.forEach(function (r) {
    console.log((r.passed ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '  -> ' + r.error : ''));
  });
  console.log(passed + '/' + results.length + ' Phase 1 tests passed.');
  return { passed: passed, total: results.length, results: results };
}

/** Asserts a successful API response and returns its data. */
function okData_(res, label) {
  if (!res || res.success !== true) throw new Error((label || 'call') + ' failed: ' + (res ? res.message : 'no response'));
  if (!res.hasOwnProperty('data') || !res.hasOwnProperty('message')) throw new Error((label || 'call') + ': bad response shape');
  return res.data;
}

/** Asserts a failed API response whose message matches pattern. */
function failMsg_(res, pattern, label) {
  if (!res || res.success !== false || res.data !== null) throw new Error((label || 'call') + ' should have failed, got ' + JSON.stringify(res).slice(0, 200));
  if (pattern && !pattern.test(res.message)) throw new Error((label || 'call') + ': message "' + res.message + '" does not match ' + pattern);
  return res.message;
}

/** ISO timestamp n days from now (Asia/Jakarta). */
function isoInDays_(n) {
  return toIso_(new Date(Date.now() + n * 86400000));
}

var P1_ = {}; // shared state between tests (IDs)

var PHASE1_TESTS_ = [

  ['empty database: every page loads with zero values', function () {
    var s = okData_(getDashboardSummary(), 'summary');
    assertEq_(s.cards.totalEpisodes, 0, 'total');
    assertEq_(s.cards.upcomingSchedules, 0, 'upcoming');
    assertEq_(s.cards.platformsEnabled, 4, 'platforms from settings');
    assertEq_(s.calendar.length, 7, '7-day calendar');
    assertEq_(s.performance.hasData, false, 'no analytics');
    assertEq_(okData_(getEpisodes()).episodes.length, 0, 'episodes');
    assertEq_(okData_(getProductionData()).items.length, 0, 'production');
    assertEq_(okData_(getPublishingData()).publications.length, 0, 'publications');
    assertEq_(okData_(getAnalyticsData()).hasData, false, 'analytics');
    assertEq_(okData_(getSettings()).groups.length, 7, 'settings groups');
  }],

  ['getAppBootstrap returns brand, enums and labels', function () {
    var b = okData_(getAppBootstrap());
    assertEq_(b.brandName, 'SciPlora', 'brand');
    assertEq_(b.enums.EPISODE_STATUS.length, 11, 'statuses');
    assertEq_(b.productionSteps.length, 7, 'steps');
    assertEq_(b.platformLabels.YOUTUBE, 'YouTube Shorts', 'label');
  }],

  ['createEpisode: auto number, default status, ignores system fields', function () {
    var a = okData_(createEpisode({ title: 'Kenapa Langit Biru?', category: 'Alam', drive_folder_id: 'HACK' }));
    assertEq_(a.episode_number, 1, 'auto number');
    assertEq_(a.status, 'IDEA', 'default status');
    assertEq_(a.drive_folder_id, '', 'drive_folder_id ignored');
    var b = okData_(createEpisode({ title: 'Bagaimana Pelangi Terbentuk?', status: 'review' }));
    assertEq_(b.episode_number, 2, 'next number');
    assertEq_(b.status, 'REVIEW', 'status normalized');
    P1_.a = a.episode_id; P1_.b = b.episode_id;
  }],

  ['createEpisode: validation errors are returned, not thrown', function () {
    failMsg_(createEpisode({ title: '' , episode_number: 5 }), /title is required/);
    failMsg_(createEpisode({ title: 'x', episode_number: 1 }), /same episode_number/);
    failMsg_(createEpisode({ title: 'x', episode_number: 2.5 }), /whole number/);
    failMsg_(createEpisode({ title: new Array(152).join('a') }), /at most 150/);
    failMsg_(createEpisode({ title: 'x', status: 'FINISHED' }), /status must be one of/);
    failMsg_(createEpisode(null), /Invalid request data/);
    failMsg_(createEpisode('text'), /Invalid request data/);
    assertEq_(okData_(getEpisodes()).episodes.length, 2, 'nothing extra created');
  }],

  ['updateEpisode and approveEpisode', function () {
    var u = okData_(updateEpisode(P1_.a, { hook: 'Phoebe melihat ke atas…', episode_id: P1_.a }));
    assertEq_(u.hook, 'Phoebe melihat ke atas…', 'hook saved');
    failMsg_(updateEpisode(P1_.a, { status: 'NOPE' }), /status must be one of/);
    failMsg_(updateEpisode('EP-MISSING0', { title: 'x' }), /not found/);
    failMsg_(updateEpisode(P1_.a, {}), /Nothing to update/);
    failMsg_(updateEpisode(P1_.a, { episode_number: 2 }), /already exists/);
    var ap = okData_(approveEpisode(P1_.a));
    assertEq_(ap.status, 'APPROVED', 'approved');
    failMsg_(approveEpisode(P1_.a), /Only episodes with status IDEA or ON HOLD/);
    var logs = dbFindAll_('ACTIVITY_LOG', { action: 'approveEpisode', entity_id: P1_.a });
    assertEq_(logs.length, 1, 'approval logged once');
  }],

  ['getEpisodes sorts newest first and decorates', function () {
    var list = okData_(getEpisodes()).episodes;
    assertEq_(list[0].episode_number, 2, 'desc order');
    // Phase 2 (AUTO-01): approving episode 1 created its production record.
    assertEq_(list[1].production.exists, true, 'production record created on approval');
    assertEq_(list[1].production.completion, 0, 'all steps pending');
    assertEq_(list[1].publishing.total, 0, 'no publications yet');
    var d = okData_(getEpisodeById(P1_.a));
    assertEq_(d.title, 'Kenapa Langit Biru?', 'detail');
    assertEq_(d.publications.length, 0, 'detail publications');
    failMsg_(getEpisodeById(''), /required/);
  }],

  ['production checklist: upsert, completion, validation', function () {
    var c = okData_(updateProductionChecklist(P1_.a, { script_status: 'DONE', voiceover_status: 'done', assets_status: 'IN_PROGRESS' }));
    assertEq_(c.completion_percentage, 29, '2 of 7 done');
    assertEq_(c.voiceover_status, 'DONE', 'normalized');
    assertEq_(c.cover_status, 'PENDING', 'default');
    var c2 = okData_(updateProductionChecklist(P1_.a, { assets_status: 'DONE' }));
    assertEq_(c2.completion_percentage, 43, '3 of 7');
    assertEq_(dbFindAll_('PRODUCTION', { episode_id: P1_.a }).length, 1, 'single row');
    assertEq_(dbFindAll_('PRODUCTION')[0].completion_percentage, 43, 'stored percentage');
    failMsg_(updateProductionChecklist(P1_.a, { script_status: 'MAYBE' }), /must be one of/);
    failMsg_(updateProductionChecklist(P1_.a, { completion_percentage: 100 }), /No checklist steps/);
    failMsg_(updateProductionChecklist('EP-MISSING0', { script_status: 'DONE' }), /not found/);
    var pd = okData_(getProductionData());
    var item = pd.items.filter(function (i) { return i.episode.episode_id === P1_.a; })[0];
    assertEq_(item.completion, 43, 'overview completion');
    assertEq_(pd.statusCounts.APPROVED, 1, 'status count');
    assertEq_(okData_(getProductionChecklist(P1_.b)).exists, false, 'default checklist');
  }],

  ['publishing: create per platform, duplicates refused', function () {
    var created = okData_(createPublicationsForEpisode(P1_.a));
    assertEq_(created.length, 4, 'four records');
    assertEq_(okData_(createPublicationsForEpisode(P1_.a)).length, 0, 'idempotent');
    failMsg_(createPublication({ episode_id: P1_.a, platform: 'TIKTOK' }), /same episode_id \+ platform/);
    failMsg_(createPublication({ episode_id: 'EP-MISSING0', platform: 'TIKTOK' }), /not found/);
    failMsg_(createPublication({ episode_id: P1_.b, platform: 'MYSPACE' }), /platform must be one of/);
    var one = okData_(createPublication({ episode_id: P1_.b, platform: 'youtube', caption: 'Halo!' }));
    assertEq_(one.status, 'DRAFT', 'default DRAFT');
    P1_.pubs = created; P1_.bYoutube = one.publication_id;
  }],

  ['publishing: status rules, URLs, published_at bookkeeping', function () {
    var yt = P1_.pubs.filter(function (p) { return p.platform === 'YOUTUBE'; })[0].publication_id;
    var ig = P1_.pubs.filter(function (p) { return p.platform === 'INSTAGRAM'; })[0].publication_id;
    failMsg_(updatePublication(yt, { status: 'SCHEDULED' }), /scheduled date and time is required/);
    var s = okData_(updatePublication(yt, { status: 'SCHEDULED', scheduled_at: isoInDays_(2), hashtags: '#SciPlora' }));
    assertEq_(s.status, 'SCHEDULED', 'scheduled');
    failMsg_(updatePublication(yt, { video_url: 'javascript:alert(1)' }), /must start with http/);
    failMsg_(updatePublication(ig, { status: 'PUBLISHED' }), /post URL is required/);
    failMsg_(markAsPublished(ig, 'not a url'), /must start with http/);
    failMsg_(markAsPublished(ig, ''), /required/);
    var pub = okData_(markAsPublished(ig, 'https://www.instagram.com/reel/abc123/'));
    assertEq_(pub.status, 'PUBLISHED', 'published');
    assert_(ISO_RE_.test(pub.published_at), 'published_at set');
    var back = okData_(updatePublication(ig, { status: 'READY' }));
    assertEq_(back.published_at, '', 'cleared when unpublished');
    okData_(markAsPublished(ig, 'https://www.instagram.com/reel/abc123/'));
    failMsg_(updatePublication(yt, { episode_id: P1_.b }), /Nothing to update/);
    var data = okData_(getPublishingData());
    assertEq_(data.publications.length, 5, 'five records');
    assertEq_(data.platformSummary.INSTAGRAM.PUBLISHED, 1, 'platform summary');
    assertEq_(data.publications[0].publication_id, yt, 'scheduled sorted first');
    assertEq_(data.publications[0].episode_title, 'Kenapa Langit Biru?', 'joined title');
  }],

  ['dashboard summary reflects real data', function () {
    var s = okData_(getDashboardSummary());
    assertEq_(s.cards.totalEpisodes, 2, 'total');
    assertEq_(s.cards.inProduction, 2, 'APPROVED + REVIEW');
    assertEq_(s.cards.upcomingSchedules, 1, 'one future schedule');
    assertEq_(s.upcoming[0].platform, 'YOUTUBE', 'upcoming item');
    var calCount = s.calendar.reduce(function (n, d) { return n + d.items.length; }, 0);
    assertEq_(calCount, 1, 'calendar has the scheduled item');
    assertEq_(s.weekly.publishedPosts, 1, 'published this week');
    assertEq_(s.weekly.publishedEpisodes, 1, 'distinct episodes');
    assertEq_(s.weekly.target, 3, 'target from settings');
    var approvedStage = s.pipeline.filter(function (p) { return p.status === 'APPROVED'; })[0];
    assertEq_(approvedStage.count, 1, 'pipeline');
    assert_(s.recentActivity.length > 0, 'activity present');
  }],

  ['deleteEpisode: refuses published, cascades drafts', function () {
    failMsg_(deleteEpisode(P1_.a), /has been published/);
    okData_(updateProductionChecklist(P1_.b, { script_status: 'DONE' }));
    var r = okData_(deleteEpisode(P1_.b));
    assertEq_(r.removed.PUBLISHING, 1, 'publication removed');
    assertEq_(r.removed.PRODUCTION, 1, 'production removed');
    assertEq_(dbFindById_('EPISODES', P1_.b), null, 'episode gone');
    assertEq_(dbFindById_('PUBLISHING', P1_.bYoutube), null, 'linked row gone');
    failMsg_(deleteEpisode(P1_.b), /not found/);
  }],

  ['analytics: latest snapshot per pair, no fabricated engagement', function () {
    dbInsert_('ANALYTICS', { episode_id: P1_.a, platform: 'TIKTOK', recorded_at: '2026-12-01 10:00', views: 100, likes: 10, comments: 2, shares: 1 });
    dbInsert_('ANALYTICS', { episode_id: P1_.a, platform: 'TIKTOK', recorded_at: '2026-12-05 10:00', views: 400, likes: 30, comments: 5, shares: 5 });
    var a = okData_(getAnalyticsData());
    assertEq_(a.hasData, true, 'has data');
    assertEq_(a.totals.views.sum, 400, 'latest only, not 500');
    assertEq_(a.engagementRate, 10, '(30+5+5)/400 = 10%');
    dbInsert_('ANALYTICS', { episode_id: P1_.a, platform: 'YOUTUBE', recorded_at: '2026-12-05 10:00', views: 600, likes: 12 });
    a = okData_(getAnalyticsData());
    assertEq_(a.totals.views.sum, 1000, 'two pairs');
    assertEq_(a.engagementRate, null, 'missing comments/shares => no rate');
    assertEq_(a.byPlatform.TIKTOK.engagementRate, 10, 'platform rate where complete');
    assertEq_(a.topEpisodes[0].title, 'Kenapa Langit Biru?', 'ranking');
    assertEq_(a.snapshotCount, 3, 'snapshots');
    failMsg_(deleteEpisode(P1_.a), /published|analytics/);
  }],

  ['settings: validated updates', function () {
    okData_(updateSetting('brand_tagline', '  Main • Jelajah • Temukan  '));
    assertEq_(getSetting_('brand_tagline'), 'Main • Jelajah • Temukan', 'trimmed');
    failMsg_(updateSetting('brand_name', ''), /cannot be empty/);
    failMsg_(updateSetting('publishing_target_per_week', '30'), /1 to 21/);
    failMsg_(updateSetting('publishing_time', '25:00'), /HH:mm/);
    assertEq_(okData_(updateSetting('publishing_time', '7:05')).value, '07:05', 'time padded');
    failMsg_(updateSetting('notification_email', 'bad@'), /valid email/);
    okData_(updateSetting('notification_email', ''));
    failMsg_(updateSetting('hashtags_default', '#ok notag'), /must start with #/);
    assertEq_(okData_(updateSetting('hashtags_default', '#A  #b #a')).value, '#A #b', 'deduped');
    failMsg_(updateSetting('brand_colors', ['#FFF']), /#RRGGBB/);
    assertEq_(JSON.stringify(okData_(updateSetting('brand_colors', ['#405b5b', '#D7A11A'])).value), '["#405B5B","#D7A11A"]', 'colors');
    failMsg_(updateSetting('publishing_days', ['MON', 'FUNDAY']), /not allowed/);
    assertEq_(JSON.stringify(okData_(updateSetting('publishing_days', ['fri', 'MON', 'mon'])).value), '["MON","FRI"]', 'days canonical');
    failMsg_(updateSetting('platforms_enabled', []), /at least 1/);
    failMsg_(updateSetting('schema_version', '9'), /managed by the system/);
    failMsg_(updateSetting('drive_root_folder_id', 'x'), /managed by the system/);
    failMsg_(updateSetting('no_such_key', 'x'), /Unknown setting/);
    var groups = okData_(getSettings()).groups;
    var brand = groups.filter(function (g) { return g.id === 'brand'; })[0];
    assertEq_(brand.items[0].key, 'brand_name', 'group order');
  }],

  ['platforms_enabled setting limits new platform records', function () {
    okData_(updateSetting('platforms_enabled', ['YOUTUBE', 'TIKTOK']));
    var ep = okData_(createEpisode({ title: 'Air Menguap' }));
    var made = okData_(createPublicationsForEpisode(ep.episode_id));
    assertEq_(made.length, 2, 'only enabled platforms');
    assertEq_(okData_(getDashboardSummary()).cards.platformsEnabled, 2, 'card count');
    okData_(updateSetting('platforms_enabled', ENUMS.PLATFORM.slice()));
  }],

  ['responses contain only JSON-safe values', function () {
    [getDashboardSummary(), getEpisodes(), getProductionData(), getPublishingData(), getAnalyticsData(), getSettings(), getAppBootstrap()]
      .forEach(function (res, i) {
        var walk = function (v, path) {
          if (v === null || ['string', 'number', 'boolean'].indexOf(typeof v) !== -1) return;
          if (v === undefined) return;
          if (typeof v === 'function') throw new Error('function at ' + path);
          if (Object.prototype.toString.call(v) === '[object Date]') throw new Error('Date at ' + path);
          Object.keys(v).forEach(function (k) { walk(v[k], path + '.' + k); });
        };
        walk(res, 'response' + i);
      });
  }]
];
