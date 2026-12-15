/**
 * TestsPhase5Import.gs — Phase 5 tests: Shorts of the channel become episodes.
 * -----------------------------------------------------------------------------
 * runPhase5ImportTests() uses the same temporary spreadsheet and fake YouTube
 * client as runPhase5Tests() (TestsPhase5.gs). No Google API is called.
 */

function runPhase5ImportTests() { return p5Run_(PHASE5_IMPORT_TESTS_, 'Phase 5 import'); }

/** A public 45-second video on the connected channel, newest first in the uploads list. */
function p5Upload_(id, title, publishedAt, over) {
  var o = over || {};
  P5_.videos[id] = { id: id, statistics: { viewCount: '100', likeCount: '5', commentCount: '1' },
    snippet: { channelId: o.channelId || 'UC_sciplora', title: title, description: 'Deskripsi ' + title, publishedAt: publishedAt },
    contentDetails: { duration: o.duration || 'PT45S' }, status: { privacyStatus: o.privacy || 'public' } };
  P5_.uploads.unshift(id);
}

function p5ByTitle_(title) { return dbFindAll_('EPISODES', { title: title }); }

var PHASE5_IMPORT_TESTS_ = [

  ['Titles and durations are read correctly', function () {
    assertEq_(ytEpisodeTitle_('Kenapa Pesawat Bisa Terbang? ✈️ | Video Sains Anak | SciPlora #shorts'), 'Kenapa Pesawat Bisa Terbang? ✈️', 'suffix');
    assertEq_(ytEpisodeTitle_('Kenapa Hujan? #sains #anak'), 'Kenapa Hujan?', 'hashtags');
    assertEq_(ytEpisodeTitle_('#shorts'), '#shorts', 'never empty');
    assertEq_(ytTitleKey_('Kenapa LANGIT Biru? ☁️'), ytTitleKey_('kenapa langit biru'), 'match ignores emoji and case');
    assertEq_([ytSeconds_('PT45S'), ytSeconds_('PT3M'), ytSeconds_('PT1H2M'), ytSeconds_('P0D'), ytSeconds_('')].join(), '45,180,3720,0,0', 'seconds');
  }],

  ['Nothing happens without a connected channel', function () {
    var d = okData_(refreshYouTube());
    assertEq_(d.connected, false, 'not connected');
    assertEq_(P5_.calls.length, 0, 'YouTube not contacted');
  }],

  ['Public Shorts become published episodes, oldest first, with their numbers', function () {
    okData_(connectYouTube('UC_sciplora'));
    p5Upload_('IMPORT00001', 'Bagaimana Pelangi Terbentuk? 🌈 | SciPlora', '2026-01-01T20:00:00Z');
    p5Upload_('IMPORT00002', 'Kenapa Langit Biru? | SciPlora', '2026-01-05T03:00:00Z');
    p5Upload_('IMPORTPRIV1', 'Rahasia', '2026-01-06T03:00:00Z', { privacy: 'private' });
    p5Upload_('IMPORTLONG1', 'Video panjang', '2026-01-07T03:00:00Z', { duration: 'PT3M1S' });
    p5Upload_('IMPORTELSE1', 'Channel lain', '2026-01-08T03:00:00Z', { channelId: 'UC_other' });
    var d = okData_(refreshYouTube(), 'import');
    assertEq_([d.added, d.linked, d.remaining, d.saved, d.held.length].join(), '2,0,0,2,0', 'counts');
    assert_(P5_.calls.indexOf('uploads:UU_sciplora') !== -1, 'uploads playlist');
    var eps = dbFindAll_('EPISODES');
    assertEq_(eps.length, 2, 'private, long and foreign videos left out');
    var first = p5ByTitle_('Bagaimana Pelangi Terbentuk? 🌈')[0];
    assertEq_(first.episode_number, 1, 'oldest is number 1');
    assertEq_(first.status, 'PUBLISHED', 'status');
    assertEq_(first.drive_folder_id, '', 'no Drive folder');
    var pub = dbFindAll_('PUBLISHING', { episode_id: first.episode_id })[0];
    assertEq_([pub.platform, pub.status, pub.platform_post_id, pub.post_url].join(), 'YOUTUBE,PUBLISHED,IMPORT00001,https://www.youtube.com/shorts/IMPORT00001', 'record');
    assertEq_(pub.published_at, '2026-01-02T03:00:00+07:00', 'real publish time, in Jakarta time');
    assertEq_(p5Snaps_(first.episode_id)[0].views, 100, 'views');
  }],

  ['A second run adds nothing', function () {
    var logs = dbFindAll_('ACTIVITY_LOG').length;
    var d = okData_(refreshYouTube());
    assertEq_([d.added, d.linked, d.saved].join(), '0,0,0', 'nothing new');
    assertEq_(dbFindAll_('EPISODES').length, 2, 'episodes');
    assertEq_(dbFindAll_('ANALYTICS').length, 2, 'snapshots');
    assertEq_(dbFindAll_('ACTIVITY_LOG').length, logs, 'no log line when nothing changed');
  }],

  ['A planned episode with the same title is linked, not duplicated', function () {
    var ep = okData_(createEpisode({ title: 'Kenapa Es Meleleh?', status: 'READY TO PUBLISH' })).episode_id;
    var pub = okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'SCHEDULED', scheduled_at: '2026-01-10 17:00', caption: 'Tetap' })).publication_id;
    p5Upload_('IMPORT00003', 'kenapa es meleleh 🧊 | SciPlora', '2026-01-10T10:00:00Z');
    var d = okData_(refreshYouTube());
    assertEq_([d.added, d.linked].join(), '0,1', 'linked');
    var rec = dbFindById_('PUBLISHING', pub);
    assertEq_([rec.status, rec.platform_post_id, rec.caption].join(), 'PUBLISHED,IMPORT00003,Tetap', 'record kept and completed');
    assertEq_(dbFindAll_('SCHEDULE', { episode_id: ep })[0].status, 'DONE', 'schedule closed');
    assertEq_(dbFindAll_('EPISODES').length, 3, 'no duplicate');
  }],

  ['While an episode waits for YouTube, an unknown title is held until the owner decides', function () {
    var ep = okData_(createEpisode({ title: 'Petir' })).episode_id;
    var pub = okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'READY' })).publication_id;
    p5Upload_('IMPORT00004', 'Kenapa Ada Guntur? | SciPlora', '2026-01-12T10:00:00Z');
    p5Upload_('IMPORT00005', 'Kenapa Kucing Menjilat? | SciPlora', '2026-01-13T10:00:00Z');
    var d = okData_(refreshYouTube());
    assertEq_([d.added, d.linked, d.held.length].join(), '0,0,2', 'held');
    failMsg_(refreshYouTube({ add: ['<x>'] }), /Invalid video ID/, 'bad id');
    d = okData_(refreshYouTube({ add: ['IMPORT00005'] }), 'add as new');
    assertEq_([d.added, d.held.length].join(), '1,1', 'only the chosen one');
    okData_(markAsPublished(pub, 'https://youtu.be/IMPORT00004'), 'link by hand');
    d = okData_(refreshYouTube());
    assertEq_([d.added, d.linked, d.held.length].join(), '0,0,0', 'settled');
  }],

  ['Many Shorts arrive in chunks across pages; numbers are saved at the end', function () {
    var before = dbFindAll_('EPISODES').length;
    var all = P5_.uploads.slice();
    // Fill the first page with videos that are already recorded.
    P5_.uploads = [];
    for (var i = 0; i < 12; i++) p5Upload_('IMPORTMANY' + String.fromCharCode(65 + i), 'Banyak ' + i, '2026-02-' + ('0' + (i + 1)).slice(-2) + 'T03:00:00Z');
    while (P5_.uploads.length < 55) P5_.uploads.unshift('IMPORT00001');
    P5_.uploads = P5_.uploads.concat(all);
    var d = okData_(refreshYouTube());
    assertEq_([d.added, d.remaining, d.saved].join(), '10,2,0', 'first chunk');
    d = okData_(refreshYouTube());
    assertEq_([d.added, d.remaining, d.saved].join(), '2,0,12', 'rest');
    assertEq_(dbFindAll_('EPISODES').length, before + 12, 'all added once');
    assert_(P5_.calls.indexOf('uploads:UU_sciplora:50') !== -1, 'second page read');
  }],

  ['A YouTube failure adds nothing and does not stop the daily job', function () {
    var n = dbFindAll_('EPISODES').length;
    p5Upload_('IMPORT00009', 'Gagal', '2026-03-01T03:00:00Z');
    P5_.failVideos = 'quotaExceeded';
    failMsg_(refreshYouTube(), /quota is used up/, 'message');
    assertEq_(okData_(runDailyJobs(), 'daily job').youtube, null, 'daily job finished');
    P5_.failVideos = null;
    assertEq_(dbFindAll_('EPISODES').length, n, 'nothing added');
    assertEq_(okData_(runDailyJobs()).youtube.added, 1, 'daily job adds it next time');
  }],

  ['A test database is never filled from the real channel', function () {
    var fake = YT_CLIENT_OVERRIDE_;
    YT_CLIENT_OVERRIDE_ = null;
    try { assertEq_(okData_(refreshYouTube()).connected, false, 'skipped'); } finally { YT_CLIENT_OVERRIDE_ = fake; }
  }]
];
