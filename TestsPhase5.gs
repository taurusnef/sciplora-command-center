/**
 * TestsPhase5.gs — Phase 5 test suite (read-only YouTube sync).
 * -----------------------------------------------------------------------------
 * runPhase5Tests() is safe to run on the real project:
 *   - data goes to a TEMPORARY spreadsheet (trashed afterwards),
 *   - YouTube is replaced by a fake client: no Google API is called,
 *   - the connected channel, last-sync and last-daily-run Script Properties are restored.
 * It therefore proves our logic, not the real YouTube connection.
 * Locally: node tests/run-tests.js
 */

function runPhase5Tests() { return p5Run_(PHASE5_TESTS_, 'Phase 5'); }

/** Shared with TestsPhase5Import.gs, which is separate to stay under the 6-minute limit. */
function p5Run_(tests, label) {
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
  var tmp = SpreadsheetApp.create('SCIPLORA_TEST_P5_' + stamp);
  var props = PropertiesService.getScriptProperties();
  var keys = [PROP_YT_CHANNEL, PROP_YT_LAST_SYNC, PROP_LAST_DAILY_RUN];
  var prevProps = keys.map(function (k) { return props.getProperty(k); });
  var prev = { db: DB_OVERRIDE_, yt: YT_CLIENT_OVERRIDE_ };
  DB_OVERRIDE_ = tmp;
  keys.forEach(function (k) { props.deleteProperty(k); });
  P5_.calls = [];
  P5_.channels = [{ id: 'UC_sciplora', snippet: { title: 'SciPlora', customUrl: '@sciplora' } }];
  P5_.others = [{ id: 'UC_public', snippet: { title: 'SciPlora!', customUrl: '@sciplora' } }];
  P5_.videos = {};
  P5_.uploads = [];
  P5_.reports = {};
  P5_.failVideos = null;
  P5_.failReport = null;
  YT_CLIENT_OVERRIDE_ = p5Client_();
  var results = [];
  try {
    setupSchema_(tmp);
    seedDefaultSettings_();
    tests.forEach(function (t) {
      try {
        t[1]();
        results.push({ name: t[0], passed: true });
      } catch (e) {
        results.push({ name: t[0], passed: false, error: e.message });
      }
    });
  } finally {
    DB_OVERRIDE_ = prev.db;
    YT_CLIENT_OVERRIDE_ = prev.yt;
    keys.forEach(function (k, i) { if (prevProps[i] === null) props.deleteProperty(k); else props.setProperty(k, prevProps[i]); });
    try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
  }
  var passed = results.filter(function (r) { return r.passed; }).length;
  results.forEach(function (r) {
    console.log((r.passed ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '  -> ' + r.error : ''));
  });
  console.log(passed + '/' + results.length + ' ' + label + ' tests passed.');
  return { passed: passed, total: results.length, results: results };
}

var P5_ = {}; // shared state between tests

/** Fake YouTube: answers from P5_.videos / P5_.reports and omits unknown IDs, like the real API. */
function p5Client_() {
  return {
    channels: function () { P5_.calls.push('channels'); return { items: P5_.channels }; },
    publicChannel: function (f) {
      P5_.calls.push('public:' + (f.forHandle || f.id));
      return { items: P5_.others.filter(function (c) { return f.id ? c.id === f.id : c.snippet.customUrl === f.forHandle.toLowerCase(); }) };
    },
    uploads: function (playlistId, token) {
      P5_.calls.push('uploads:' + playlistId + (token ? ':' + token : ''));
      var from = Number(token) || 0;
      var page = { items: P5_.uploads.slice(from, from + 50).map(function (id) { return { contentDetails: { videoId: id } }; }) };
      if (P5_.uploads.length > from + 50) page.nextPageToken = String(from + 50);
      return page;
    },
    videos: function (ids) {
      P5_.calls.push('videos:' + ids.length);
      if (P5_.failVideos) throw new Error(P5_.failVideos);
      return { items: ids.filter(function (id) { return P5_.videos[id]; }).map(function (id) { return P5_.videos[id]; }) };
    },
    report: function (params) {
      P5_.calls.push('report');
      P5_.lastReport = params;
      if (P5_.failReport) throw new Error(P5_.failReport);
      // Column order differs from the request on purpose.
      return {
        columnHeaders: [{ name: 'video' }, { name: 'subscribersGained' }, { name: 'shares' }, { name: 'estimatedMinutesWatched' }, { name: 'averageViewPercentage' }, { name: 'views' }],
        rows: params.filters.replace('video==', '').split(',').filter(function (id) { return P5_.reports[id]; }).map(function (id) {
          var r = P5_.reports[id];
          return [id, r.subs, r.shares, r.minutes, r.pct, 1];
        })
      };
    }
  };
}

function p5Video_(id, stats, channelId) {
  P5_.videos[id] = { id: id, snippet: { channelId: channelId || 'UC_sciplora', publishedAt: '2026-01-10T03:00:00Z' }, statistics: stats };
}

/** Creates an episode with a published YouTube record. */
function p5Episode_(title, url) {
  var ep = okData_(createEpisode({ title: title }), 'episode').episode_id;
  var pub = okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'DRAFT' }), 'publication').publication_id;
  okData_(markAsPublished(pub, url), 'published');
  return { ep: ep, pub: pub };
}

function p5Row_(data, episodeId) { return data.rows.filter(function (r) { return r.episode_id === episodeId; })[0]; }
function p5Snaps_(episodeId) { return dbFindAll_('ANALYTICS', { episode_id: episodeId, platform: 'YOUTUBE' }); }

var PHASE5_TESTS_ = [

  ['Sync is off until a channel is connected', function () {
    var s = okData_(getYouTubeStatus());
    assertEq_(s.available, true, 'available');
    assertEq_(s.channel, null, 'not connected');
    failMsg_(syncYouTubeAnalytics({ dryRun: false }), /Connect your YouTube channel first/, 'refused');
    assertEq_(P5_.calls.length, 0, 'YouTube not contacted');
  }],

  ['connectYouTube accepts only a channel of this account', function () {
    assertEq_(okData_(findYouTubeChannels()).channels[0].title, 'SciPlora', 'found');
    assertEq_(okData_(getYouTubeStatus()).channel, null, 'finding saves nothing');
    failMsg_(connectYouTube('UC_someone_else'), /does not belong/, 'foreign channel');
    failMsg_(connectYouTube(''), /required/, 'empty');
    assertEq_(okData_(connectYouTube('UC_sciplora')).channel.id, 'UC_sciplora', 'connected');
    var keep = P5_.channels;
    P5_.channels = [];
    failMsg_(findYouTubeChannels(), /no YouTube channel/, 'no channel');
    P5_.channels = keep;
    failMsg_(syncYouTubeAnalytics(), /No published YouTube records/, 'nothing published');
  }],

  ['Check shows the numbers and writes nothing', function () {
    P5_.a = p5Episode_('Kenapa Langit Biru?', 'https://www.youtube.com/shorts/AAAAAAAAAA1');
    p5Video_('AAAAAAAAAA1', { viewCount: '1000', likeCount: '80', commentCount: '10' });
    P5_.reports.AAAAAAAAAA1 = { subs: 4, shares: 10, minutes: 123, pct: 71.239 };
    var d = okData_(syncYouTubeAnalytics(), 'check');
    assertEq_(d.dryRun, true, 'check is the default');
    assertEq_(d.ready, 1, 'ready');
    var s = p5Row_(d, P5_.a.ep).snapshot;
    assertEq_(s.views, 1000, 'views as a number');
    assertEq_(s.shares, 10, 'shares matched by column name');
    assertEq_(s.followers, 4, 'subscribers gained');
    assertEq_(s.watch_time, 2.05, '123 min in hours');
    assertEq_(s.retention, 71.24, 'retention');
    assertEq_(s.engagement_rate, 10, '(80+10+10)/1000');
    assertEq_(P5_.lastReport.ids, 'channel==UC_sciplora', 'report channel');
    assertEq_(P5_.lastReport.startDate, '2026-01-09', 'starts before the first publish date');
    assertEq_(dbFindAll_('ANALYTICS').length, 0, 'nothing written');
    assertEq_(okData_(getYouTubeStatus()).lastSync, null, 'no sync recorded');
  }],

  ['Save writes one snapshot per day, even when pressed twice', function () {
    var d = okData_(syncYouTubeAnalytics({ dryRun: false }), 'save');
    assertEq_(d.saved, 1, 'saved');
    assertEq_(p5Snaps_(P5_.a.ep).length, 1, 'one row');
    assertEq_(okData_(getYouTubeStatus()).lastSync.saved, 1, 'last sync recorded');
    var n = P5_.calls.length;
    var again = okData_(syncYouTubeAnalytics({ dryRun: false }), 'again');
    assertEq_(again.saved, 0, 'nothing new');
    assertEq_(again.skipped, 1, 'skipped');
    assertEq_(P5_.calls.length, n, 'YouTube not contacted when nothing is open');
    assertEq_(p5Snaps_(P5_.a.ep).length, 1, 'still one row');
  }],

  ['Missing numbers stay empty, never 0', function () {
    var e = p5Episode_('Mengapa Es Mencair?', 'https://youtu.be/BBBBBBBBBB2');
    p5Video_('BBBBBBBBBB2', { viewCount: '0', likeCount: '0' }); // comments off; not in the report yet
    var r = p5Row_(okData_(syncYouTubeAnalytics({ dryRun: false })), e.ep);
    assert_(/Not reported by YouTube: comments, shares/.test(r.message), r.message);
    var s = p5Snaps_(e.ep)[0];
    assertEq_(s.views, 0, 'a reported 0 is kept');
    ['comments', 'shares', 'followers', 'watch_time', 'retention', 'engagement_rate'].forEach(function (f) { assertEq_(s[f], '', f + ' empty'); });
  }],

  ['Retention above 100% is left empty, not cut to 100', function () {
    var e = p5Episode_('Pelangi', 'https://www.youtube.com/watch?v=CCCCCCCCCC3');
    p5Video_('CCCCCCCCCC3', { viewCount: '5', likeCount: '1', commentCount: '0' });
    P5_.reports.CCCCCCCCCC3 = { subs: 0, shares: 0, minutes: 3, pct: 118.4 };
    var r = p5Row_(okData_(syncYouTubeAnalytics({ dryRun: false })), e.ep);
    assert_(/above 100%/.test(r.message), r.message);
    assertEq_(p5Snaps_(e.ep)[0].retention, '', 'empty');
    assertEq_(p5Snaps_(e.ep)[0].shares, 0, 'other numbers kept');
  }],

  ['Wrong, foreign, deleted and duplicate videos are refused; good ones still save', function () {
    var foreign = p5Episode_('Foreign', 'https://www.youtube.com/shorts/DDDDDDDDDD4');
    p5Video_('DDDDDDDDDD4', { viewCount: '999999' }, 'UC_other');
    var gone = p5Episode_('Gone', 'https://www.youtube.com/shorts/EEEEEEEEEE5');
    var noId = p5Episode_('No id', 'https://www.youtube.com/@sciplora');
    var twin1 = p5Episode_('Twin 1', 'https://www.youtube.com/shorts/FFFFFFFFFF6');
    var twin2 = p5Episode_('Twin 2', 'https://youtu.be/FFFFFFFFFF6');
    p5Video_('FFFFFFFFFF6', { viewCount: '7' });
    var good = p5Episode_('Good', 'https://www.youtube.com/shorts/GGGGGGGGGG7');
    p5Video_('GGGGGGGGGG7', { viewCount: '70' });
    var d = okData_(syncYouTubeAnalytics({ dryRun: false }), 'mixed');
    assert_(/not on the connected channel/.test(p5Row_(d, foreign.ep).message), 'foreign');
    assert_(/did not return/.test(p5Row_(d, gone.ep).message), 'gone');
    assert_(/No YouTube video ID/.test(p5Row_(d, noId.ep).message), 'no id');
    assert_(/Another episode/.test(p5Row_(d, twin1.ep).message) && /Another episode/.test(p5Row_(d, twin2.ep).message), 'twins');
    assertEq_(d.errors, 5, 'errors');
    assertEq_(d.saved, 1, 'good one saved');
    [foreign, gone, noId, twin1, twin2].forEach(function (x) { assertEq_(p5Snaps_(x.ep).length, 0, 'no row'); });
    assertEq_(p5Snaps_(good.ep)[0].views, 70, 'good');
  }],

  ['A failed read saves nothing; a failed report is announced', function () {
    var e = p5Episode_('Petir', 'https://www.youtube.com/shorts/HHHHHHHHHH8');
    p5Video_('HHHHHHHHHH8', { viewCount: '50', likeCount: '5', commentCount: '1' });
    var before = dbFindAll_('ANALYTICS').length;
    P5_.failVideos = 'API call to youtube.videos.list failed: quotaExceeded key=SECRET123';
    var res = syncYouTubeAnalytics({ dryRun: false });
    failMsg_(res, /quota is used up/, 'quota');
    assert_(res.message.indexOf('SECRET123') === -1, 'raw Google error is not shown');
    P5_.failVideos = 'Request had insufficient authentication scopes.';
    failMsg_(syncYouTubeAnalytics(), /refused access/, 'authorization');
    P5_.failVideos = null;
    assertEq_(dbFindAll_('ANALYTICS').length, before, 'nothing written');
    P5_.failReport = 'Internal error';
    var d = okData_(syncYouTubeAnalytics(), 'report failed');
    P5_.failReport = null;
    assertEq_(d.warnings.length, 1, 'warned');
    assertEq_(p5Row_(d, e.ep).snapshot.views, 50, 'views still right');
    assertEq_(p5Row_(d, e.ep).snapshot.shares, '', 'shares empty');
  }],

  ['More than 50 videos are read in batches', function () {
    var rows = [], byId = {};
    for (var i = 0; i < 51; i++) {
      var id = 'Batch' + ('00000' + i).slice(-6);
      p5Video_(id, { viewCount: String(i) });
      byId['EP-' + i] = { episode_id: 'EP-' + i };
      rows.push({ episode_id: 'EP-' + i, video_id: id, status: 'ok', message: '', snapshot: null });
    }
    P5_.calls = [];
    ytFillNumbers_(rows, 'UC_sciplora', byId, []);
    assertEq_(P5_.calls.join(), 'videos:50,videos:1,report,report', 'calls');
    assertEq_(rows[50].snapshot.views, 50, 'last one filled');
  }],

  ['Disconnecting stops sync and keeps snapshots; responses are JSON-safe', function () {
    var n = dbFindAll_('ANALYTICS').length;
    assertEq_(okData_(disconnectYouTube()).channel, null, 'disconnected');
    failMsg_(syncYouTubeAnalytics(), /Connect your YouTube channel first/, 'off again');
    assertEq_(dbFindAll_('ANALYTICS').length, n, 'snapshots kept');
    [getYouTubeStatus(), findYouTubeChannels(), connectYouTube(null), syncYouTubeAnalytics(null)].forEach(function (r, i) {
      var copy = JSON.parse(JSON.stringify(r));
      assert_(copy.hasOwnProperty('success') && copy.hasOwnProperty('message'), 'shape ' + i);
    });
  }],

  ['Channel handles, links and IDs are read correctly; anything else is refused', function () {
    var uc = 'UCabcdefghijklmnopqrstuv';
    ['@SciPlora', 'SciPlora', ' youtube.com/@SciPlora ', 'https://www.youtube.com/@SciPlora/shorts?x=1'].forEach(function (s) {
      assertEq_(ytChannelFilter_(s).forHandle, '@SciPlora', s);
    });
    [uc, 'https://m.youtube.com/channel/' + uc + '/videos'].forEach(function (s) { assertEq_(ytChannelFilter_(s).id, uc, s); });
    ['@', 'a b c', 'https://example.com/@SciPlora', '<script>'].forEach(function (s) {
      failMsg_(findYouTubeChannels(s), /Enter the channel handle/, s);
    });
    failMsg_(findYouTubeChannels('@nobody'), /no channel with that handle/, 'unknown');
  }],

  ['Public mode: connected by handle, reads no Analytics report, leaves private numbers empty', function () {
    var found = okData_(findYouTubeChannels('@SciPlora'), 'find');
    assertEq_(found.publicOnly, true, 'public');
    assertEq_(found.channels[0].id, 'UC_public', 'found');
    assertEq_(okData_(getYouTubeStatus()).channel, null, 'finding saves nothing');
    failMsg_(connectYouTube('UC_public'), /does not belong/, 'not connected as an own channel');
    failMsg_(connectYouTube('UC_nobody', { publicOnly: true }), /did not return that channel/, 'unknown id');
    assertEq_(okData_(connectYouTube('UC_public', { publicOnly: true })).channel.publicOnly, true, 'connected');

    var e = p5Episode_('Publik', 'https://www.youtube.com/shorts/IIIIIIIIII9');
    p5Video_('IIIIIIIIII9', { viewCount: '300', likeCount: '20', commentCount: '2' }, 'UC_public');
    P5_.reports.IIIIIIIIII9 = { subs: 1, shares: 1, minutes: 1, pct: 1 };
    var other = p5Episode_('Bukan milik kita', 'https://www.youtube.com/shorts/JJJJJJJJJJ0');
    p5Video_('JJJJJJJJJJ0', { viewCount: '9' }, 'UC_other');
    P5_.calls = [];
    var d = okData_(syncYouTubeAnalytics({ dryRun: false }), 'save');
    assert_(P5_.calls.indexOf('report') === -1, 'no Analytics call');
    assertEq_(d.warnings.length, 0, 'no warning');
    assertEq_(p5Row_(d, e.ep).message, '', 'no note about shares on each row');
    assert_(/not on the connected channel/.test(p5Row_(d, other.ep).message), 'other channels still refused');
    var s = p5Snaps_(e.ep)[0];
    assertEq_([s.views, s.likes, s.comments].join(), '300,20,2', 'public numbers');
    ['shares', 'followers', 'watch_time', 'retention', 'engagement_rate'].forEach(function (f) { assertEq_(s[f], '', f + ' empty'); });
    okData_(disconnectYouTube());
  }]
];
