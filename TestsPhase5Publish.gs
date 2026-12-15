/**
 * TestsPhase5Publish.gs — tests for the publishing screen (PublishStudio.gs).
 * -----------------------------------------------------------------------------
 * runPhase5PublishTests() is safe on the real project: temporary spreadsheet,
 * a fake HTTP layer that behaves like YouTube's resumable upload (Google is never
 * called), and all Script Properties it touches are restored.
 * It proves our logic, not the real upload.
 */

function runPhase5PublishTests() {
  var props = PropertiesService.getScriptProperties();
  var keys = [PROP_YT_CLIENT_ID, PROP_YT_CLIENT_SECRET, PROP_YT_UPLOAD_AUTH, PROP_YT_FILE_JOB];
  var before = keys.map(function (k) { return props.getProperty(k); });
  P5P_ = { calls: [], got: 0, starts: 0, size: 0, fail: null, videos: {}, meta: null };
  YT_HTTP_OVERRIDE_ = p5pHttp_;
  keys.forEach(function (k) { props.deleteProperty(k); });
  try {
    // Apps Script kills a run after 6 minutes without restoring the properties, so stop in time.
    var stopAt = Date.now() + 4 * 60 * 1000;
    return p5Run_(PHASE5_PUBLISH_TESTS_.map(function (t) {
      return [t[0], function () { assert_(Date.now() < stopAt, 'not run: time limit'); t[1](); }];
    }), 'Phase 5 publishing screen');
  } finally {
    YT_HTTP_OVERRIDE_ = null;
    keys.forEach(function (k, i) { if (before[i] === null) props.deleteProperty(k); else props.setProperty(k, before[i]); });
  }
}

var P5P_ = {};
var P5P_VIDEO_ = 'UPLOADED001';

/** Fake YouTube: counts received bytes and answers like the resumable protocol. */
function p5pHttp_(url, opts) {
  P5P_.calls.push({ url: url, opts: opts });
  var r = { code: 200, body: {}, headers: {} };
  if (url.indexOf('oauth2.googleapis.com/token') !== -1) r.body = { access_token: 'ACCESS1' };
  else if (url.indexOf('thumbnails/set') !== -1) r = P5P_.cover || { code: 200, body: { items: [{ high: { url: 'https://i.ytimg.com/vi/x/hq.jpg' } }] } };
  else if (url.indexOf('uploadType=resumable') !== -1) {
    P5P_.starts++; P5P_.got = 0; P5P_.meta = JSON.parse(opts.payload); P5P_.size = Number(opts.headers['X-Upload-Content-Length']);
    r.headers = { Location: 'https://upload.example/?upload_id=S' + P5P_.starts };
  } else if (url.indexOf('https://upload.example/') === 0) {
    var m = opts.headers['Content-Range'].match(/^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/);
    if (P5P_.fail === 'before') throw new Error('Address unavailable: ' + url);
    if (m[1] !== undefined && Number(m[1]) === P5P_.got && Number(m[2]) - Number(m[1]) + 1 === opts.payload.length) P5P_.got = Number(m[2]) + 1;
    if (P5P_.fail === 'after') throw new Error('Address unavailable: ' + url);
    if (P5P_.fail) r.code = P5P_.fail;
    else if (P5P_.got === P5P_.size) {
      P5P_.videos[P5P_VIDEO_] = { id: P5P_VIDEO_, status: { uploadStatus: 'uploaded', privacyStatus: 'private', publishAt: P5P_.noTime ? '' : P5P_.meta.status.publishAt }, processingDetails: { processingStatus: 'processing' } };
      r.body = P5P_.videos[P5P_VIDEO_];
    } else { r.code = 308; if (P5P_.got) r.headers = { Range: 'bytes=0-' + (P5P_.got - 1) }; }
  } else if (url.indexOf('/videos?') !== -1) {
    var v = P5P_.videos[decodeURIComponent(url.split('id=').pop())];
    r.body = { items: v ? [v] : [] };
  }
  return { getResponseCode: function () { return r.code; }, getContentText: function () { return JSON.stringify(r.body); },
    getHeaders: function () { return r.headers || {}; } };
}

function p5pBase64_(length) {
  var a = [];
  for (var i = 0; i < length; i++) a.push(65);
  return Utilities.base64Encode(a);
}
function p5pAt_(days, time) { return addDaysKey_(toDateKey_(new Date()), days) + 'T' + time; }
function p5pItem_(platform, at) {
  return { platform: platform, title: 'Judul ' + platform, description: 'Isi ' + platform, hashtags: '#SciPlora #' + platform, scheduled_at: at };
}
function p5pEpisode_(title) { return okData_(createEpisode({ title: title })).episode_id; }
function p5pPub_(id, platform) { return dbFindAll_('PUBLISHING', { episode_id: id, platform: platform })[0]; }
var P5P_UNIT_ = 256 * 1024;
var P5P_FILE_ = { name: 'uji.mp4', size: P5P_UNIT_ + 10, mimeType: 'video/mp4' };
/** New episode with a saved YouTube plan. */
function p5pReady_(title, days) {
  var id = p5pEpisode_(title);
  okData_(savePublishingPlan(id, [p5pItem_('YOUTUBE', p5pAt_(days, '17:00'))]), 'plan');
  return id;
}

var PHASE5_PUBLISH_TESTS_ = [

  ['A new episode gets a plan for three platforms, without Instagram and without writing', function () {
    P5P_.id = p5pEpisode_('Kenapa langit biru?');
    var d = okData_(getPublishingPlan(P5P_.id));
    assertEq_(d.items.map(function (i) { return i.platform; }).join(), 'YOUTUBE,TIKTOK,FACEBOOK', 'platforms');
    assert_(d.items.every(function (i) { return i.title && i.description && i.scheduled_at > toIso_(new Date()); }), 'texts and times proposed');
    assertEq_(d.upload.ready, false, 'no permission yet');
    assertEq_(dbFindAll_('PUBLISHING').length + dbFindAll_('CAPTIONS').length, 0, 'nothing written');
  }],

  ['Each platform keeps its own text and time', function () {
    okData_(savePublishingPlan(P5P_.id, [p5pItem_('YOUTUBE', p5pAt_(3, '17:00')), p5pItem_('TIKTOK', p5pAt_(3, '18:00')), p5pItem_('FACEBOOK', p5pAt_(4, '09:30'))]));
    var t = p5pPub_(P5P_.id, 'TIKTOK'), f = p5pPub_(P5P_.id, 'FACEBOOK');
    assertEq_([t.status, t.scheduled_at.slice(11, 16), t.hashtags].join(), 'READY,18:00,#SciPlora #TIKTOK', 'TikTok');
    assertEq_(f.caption, 'Judul FACEBOOK\n\nIsi FACEBOOK', 'Facebook text');
    assertEq_(dbFindAll_('SCHEDULE', { episode_id: P5P_.id }).length, 3, 'calendar');
    okData_(savePublishingPlan(P5P_.id, [p5pItem_('TIKTOK', p5pAt_(3, '18:00'))]), 'again');
    assertEq_(dbFindAll_('PUBLISHING').length + dbFindAll_('CAPTIONS').length, 6, 'no duplicates');
  }],

  ['One mistake saves nothing', function () {
    var id = p5pEpisode_('Salah');
    var good = p5pItem_('TIKTOK', p5pAt_(3, '18:00'));
    var bad = function (change) { var b = p5pItem_('YOUTUBE', p5pAt_(3, '17:00')); Object.keys(change).forEach(function (k) { b[k] = change[k]; }); return savePublishingPlan(id, [good, b]); };
    failMsg_(bad({ scheduled_at: p5pAt_(-1, '17:00') }), /in the past/, 'past');
    failMsg_(bad({ title: '' }), /Title cannot be empty/, 'title');
    failMsg_(bad({ title: new Array(102).join('a') }), /at most 100/, 'long title');
    failMsg_(bad({ description: 'a <b>' }), /does not allow </, 'characters');
    failMsg_(bad({ hashtags: 'tanpa pagar' }), /must start with #/, 'hashtag');
    failMsg_(bad({ platform: 'INSTAGRAM' }), /Unknown platform/, 'Instagram');
    failMsg_(bad({ platform: 'TIKTOK' }), /appears twice/, 'twice');
    failMsg_(savePublishingPlan(id, []), /Nothing to save/, 'empty');
    assertEq_(dbFindAll_('PUBLISHING', { episode_id: id }).length + dbFindAll_('CAPTIONS', { episode_id: id }).length, 0, 'nothing saved');
  }],

  ['Nothing is sent without permission, a plan, a video and enough time', function () {
    failMsg_(startYouTubeVideo(P5P_.id, P5P_FILE_), /Allow uploads to YouTube/, 'permission');
    var props = PropertiesService.getScriptProperties();
    props.setProperty(PROP_YT_CLIENT_ID, 'client-1');
    props.setProperty(PROP_YT_CLIENT_SECRET, 'SECRET1');
    okData_(connectYouTube('UC_sciplora'));
    props.setProperty(PROP_YT_UPLOAD_AUTH, JSON.stringify({ refreshToken: 'REFRESH1', channelId: 'UC_sciplora', title: 'SciPlora', connectedAt: nowIso_() }));
    failMsg_(startYouTubeVideo(p5pEpisode_('Belum ada rencana'), P5P_FILE_), /Save the YouTube title/, 'no plan');
    failMsg_(startYouTubeVideo(P5P_.id, { name: 'a.txt', size: 5, mimeType: 'text/plain' }), /Choose a video/, 'type');
    failMsg_(startYouTubeVideo(P5P_.id, { name: 'a.mp4', size: 0, mimeType: 'video/mp4' }), /empty/, 'empty');
    failMsg_(startYouTubeVideo(P5P_.id, { name: 'a.mp4', size: 501 * 1024 * 1024, mimeType: 'video/mp4' }), /larger than 500 MB/, 'large');
    var soon = p5pEpisode_('Terlalu cepat');
    okData_(savePublishingPlan(soon, [p5pItem_('YOUTUBE', toIso_(new Date(Date.now() + 5 * 60000)))]));
    failMsg_(startYouTubeVideo(soon, P5P_FILE_), /at least 15 minutes/, 'too soon');
    assertEq_(P5P_.starts, 0, 'nothing sent');
  }],

  ['The video is sent in parts: private, with its own publish time', function () {
    var s = okData_(startYouTubeVideo(P5P_.id, P5P_FILE_));
    assert_(!/upload_id|ACCESS1|REFRESH1|SECRET1/.test(JSON.stringify(s)), 'no address or secret on the page');
    assertEq_([P5P_.meta.status.privacyStatus, P5P_.meta.status.publishAt, P5P_.meta.status.selfDeclaredMadeForKids].join(), 'private,' + p5pAt_(3, '17:00') + ':00+07:00,true', 'status');
    assertEq_(P5P_.meta.snippet.title + '|' + P5P_.meta.snippet.description, 'Judul YOUTUBE|Isi YOUTUBE\n\n#SciPlora #YOUTUBE', 'text');
    failMsg_(sendYouTubeVideoPart(s.uploadId, 0, p5pBase64_(100)), /wrong size/, 'odd part');
    failMsg_(sendYouTubeVideoPart('other', 0, p5pBase64_(100)), /no longer active/, 'other upload');
    var p1 = okData_(sendYouTubeVideoPart(s.uploadId, 0, p5pBase64_(P5P_UNIT_)));
    assertEq_([p1.next, p1.done].join(), P5P_UNIT_ + ',false', 'first part');
    assertEq_(okData_(sendYouTubeVideoPart(s.uploadId, 0, p5pBase64_(P5P_UNIT_))).next, P5P_UNIT_, 'a repeated part is not sent twice');
    var p2 = okData_(sendYouTubeVideoPart(s.uploadId, P5P_UNIT_, p5pBase64_(10)));
    assertEq_([p2.done, p2.videoId, p2.warning].join(), 'true,' + P5P_VIDEO_ + ',', 'finished');
    var pub = p5pPub_(P5P_.id, 'YOUTUBE');
    assertEq_([pub.status, pub.platform_post_id, pub.scheduled_at].join(), 'SCHEDULED,' + P5P_VIDEO_ + ',' + p5pAt_(3, '17:00') + ':00+07:00', 'record');
    assert_(/studio\.youtube\.com/.test(p5pPub_(P5P_.id, 'TIKTOK').video_url), 'TikTok record has the video link');
    assertEq_(PropertiesService.getScriptProperties().getProperty(PROP_YT_FILE_JOB), null, 'job closed');
  }],

  ['A sent video is not sent or changed again from here', function () {
    failMsg_(startYouTubeVideo(P5P_.id, P5P_FILE_), /already on YouTube/, 'second copy');
    var it = p5pItem_('YOUTUBE', p5pAt_(5, '17:00'));
    it.title = 'Lain';
    var d = okData_(savePublishingPlan(P5P_.id, [it]));
    assertEq_([d.items[0].locked, d.items[0].title].join(), 'true,Judul YOUTUBE', 'unchanged');
    var moved = okData_(reschedulePublication(p5pPub_(P5P_.id, 'YOUTUBE').publication_id, p5pAt_(3, '17:30')));
    assert_(/does not change/.test(moved.warnings.join()), 'the owner is told');
    failMsg_(releaseYouTubeVideo(P5P_.id), /still on YouTube/, 'not released');
    assertEq_(P5P_.starts, 1, 'one upload');
  }],

  ['The cover waits for YouTube and must be a real image', function () {
    var jpg = Utilities.base64Encode([-1, -40, -1, -32, 1]);
    failMsg_(setYouTubeCover(P5P_.id, p5pBase64_(5)), /JPG or PNG/, 'not an image');
    failMsg_(setYouTubeCover(P5P_.id, jpg), /still processing/, 'early');
    P5P_.videos[P5P_VIDEO_].processingDetails.processingStatus = 'succeeded';
    assertEq_(okData_(getYouTubeVideoState(P5P_.id)).processing, 'succeeded', 'state');
    P5P_.cover = { code: 403, body: {} };
    failMsg_(setYouTubeCover(P5P_.id, jpg), /verified phone/, 'refused');
    P5P_.cover = null;
    okData_(setYouTubeCover(P5P_.id, jpg));
    assertEq_(P5P_.calls[P5P_.calls.length - 1].opts.contentType, 'image/jpeg', 'type from content');
    assert_(/ytimg/.test(p5pPub_(P5P_.id, 'YOUTUBE').cover_url), 'recorded');
  }],

  ['When YouTube makes it public, the record becomes PUBLISHED without a new episode', function () {
    var episodes = dbFindAll_('EPISODES').length;
    var real = YT_CLIENT_OVERRIDE_, privacy = 'private';
    YT_CLIENT_OVERRIDE_ = { uploads: function () { return { items: [{ contentDetails: { videoId: P5P_VIDEO_ } }] }; },
      videos: function (ids) { return { items: ids.map(function (id) { return { id: id, snippet: { channelId: 'UC_sciplora', title: 'Judul YOUTUBE', publishedAt: '2026-12-01T10:00:00Z' }, status: { privacyStatus: privacy }, contentDetails: { duration: 'PT40S' }, statistics: {} }; }) }; } };
    try {
      assertEq_(ytMarkPublic_(), 0, 'still private');
      privacy = 'public';
      assertEq_(ytMarkPublic_(), 1, 'public');
      assertEq_(ytNewShorts_('UC_sciplora', ytKnownVideoIds_()).length, 0, 'not imported again');
    } finally { YT_CLIENT_OVERRIDE_ = real; }
    var pub = p5pPub_(P5P_.id, 'YOUTUBE');
    assertEq_([pub.status, pub.post_url, pub.published_at].join(), 'PUBLISHED,https://www.youtube.com/shorts/' + P5P_VIDEO_ + ',2026-12-01T17:00:00+07:00', 'record');
    assertEq_(dbFindAll_('EPISODES').length, episodes, 'no new episode');
    P5P_.videos = {};
  }],

  ['After a lost connection the upload continues where YouTube is', function () {
    var id = P5P_.id2 = p5pReady_('Sambungan putus', 6);
    var s = okData_(startYouTubeVideo(id, P5P_FILE_));
    P5P_.fail = 'after';
    var res = sendYouTubeVideoPart(s.uploadId, 0, p5pBase64_(P5P_UNIT_));
    failMsg_(res, /No connection to Google/, 'reported');
    assert_(res.message.indexOf('upload_id') === -1, 'address not shown');
    P5P_.fail = 503;
    failMsg_(startYouTubeVideo(id, P5P_FILE_), /code 503/, 'unknown outcome: no new upload');
    P5P_.fail = null;
    var n = P5P_.starts, again = okData_(startYouTubeVideo(id, P5P_FILE_));
    assertEq_([again.next, P5P_.starts].join(), P5P_UNIT_ + ',' + n, 'continues');
    failMsg_(sendYouTubeVideoPart(s.uploadId, P5P_UNIT_, p5pBase64_(10)), /no longer active/, 'the old tab stops');
    failMsg_(startYouTubeVideo(p5pReady_('Lain', 8), P5P_FILE_), /Another episode/, 'one upload at a time');
    // The last answer is lost although the video arrived.
    P5P_.fail = 'after';
    okFail_(sendYouTubeVideoPart(again.uploadId, P5P_UNIT_, p5pBase64_(10)));
    P5P_.fail = null;
    assertEq_([okData_(startYouTubeVideo(id, P5P_FILE_)).done, P5P_.starts, p5pPub_(id, 'YOUTUBE').status].join(), 'true,' + n + ',SCHEDULED', 'found, not sent twice');
  }],

  ['Changed text starts a new upload instead of keeping the old text', function () {
    P5P_.videos = {};
    var id = p5pReady_('Teks berubah', 10);
    okData_(startYouTubeVideo(id, P5P_FILE_));
    var n = P5P_.starts, it = p5pItem_('YOUTUBE', p5pAt_(10, '17:00'));
    it.title = 'Judul baru';
    okData_(savePublishingPlan(id, [it]));
    assertEq_(okData_(startYouTubeVideo(id, P5P_FILE_)).next, 0, 'from the start');
    assertEq_([P5P_.starts, P5P_.meta.snippet.title].join(), (n + 1) + ',Judul baru', 'new text');
    PropertiesService.getScriptProperties().deleteProperty(PROP_YT_FILE_JOB);
  }],

  ['Fallback: a Drive video is sent in one piece', function () {
    var id = p5pReady_('Dari Drive', 14);
    var real = ytDriveVideo_;
    ytDriveVideo_ = function () { return { name: 'd.mp4', size: 20, mimeType: 'video/mp4', blob: function () { return { getBytes: function () { return Utilities.base64Decode(p5pBase64_(20)); } }; } }; };
    try { assertEq_(okData_(sendYouTubeVideoFromDrive(id, 'link')).done, true, 'sent'); } finally { ytDriveVideo_ = real; }
    assertEq_(p5pPub_(id, 'YOUTUBE').status, 'SCHEDULED', 'record');
    failMsg_(sendYouTubeVideoFromDrive(id, 'https://example.com/a.mp4'), /Paste the Google Drive link/, 'other link');
    P5P_.videos = {};
  }],

  ['A video without a publish time, refused or deleted on YouTube is reported', function () {
    var id = p5pReady_('Tanpa jadwal', 12);
    P5P_.noTime = true;
    var s = okData_(startYouTubeVideo(id, { name: 'k.mp4', size: 10, mimeType: 'video/mp4' }));
    assert_(/without a publish time/.test(okData_(sendYouTubeVideoPart(s.uploadId, 0, p5pBase64_(10))).warning), 'warning');
    assertEq_(p5pPub_(id, 'YOUTUBE').status, 'READY', 'not called scheduled');
    P5P_.noTime = false;
    P5P_.videos[P5P_VIDEO_].status = { uploadStatus: 'rejected', rejectionReason: 'duplicate' };
    assertEq_(okData_(getYouTubeVideoState(id)).processing, 'failed', 'refused');
    assertEq_(p5pPub_(id, 'YOUTUBE').status, 'FAILED', 'record');
    P5P_.videos = {};
    assertEq_(okData_(getYouTubeVideoState(id)).exists, false, 'deleted');
    okData_(releaseYouTubeVideo(id));
    assertEq_([p5pPub_(id, 'YOUTUBE').status, p5pPub_(id, 'YOUTUBE').platform_post_id].join(), 'READY,', 'free again');
  }]
];
