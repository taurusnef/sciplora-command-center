/**
 * TestsPhase5Upload.gs — tests for the YouTube upload permission and private uploads.
 * -----------------------------------------------------------------------------
 * runPhase5UploadTests() is safe on the real project: temporary spreadsheet and
 * Drive folder (trashed afterwards), a fake HTTP layer (Google is never called),
 * and all Script Properties it touches are restored.
 * It proves our logic, not the real upload.
 */

function runPhase5UploadTests() {
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
  var props = PropertiesService.getScriptProperties();
  var keys = [PROP_YT_CLIENT_ID, PROP_YT_CLIENT_SECRET, PROP_YT_UPLOAD_AUTH, PROP_YT_UPLOAD_NONCE, PROP_YT_UPLOAD_JOB];
  var before = keys.map(function (k) { return props.getProperty(k); });
  var folder = DriveApp.createFolder('SCIPLORA_TEST_P5U_' + stamp);
  P5U_.video = folder.createFile('uji.mp4', 'demo', 'video/mp4');
  P5U_.text = folder.createFile('naskah.txt', 'demo', 'text/plain');
  P5U_.calls = [];
  P5U_.put = { code: 200, body: { id: 'UPLOADED001' } };
  P5U_.token = { code: 200, body: { access_token: 'ACCESS1', refresh_token: 'REFRESH1', scope: YT_UPLOAD_SCOPES_ } };
  P5U_.channel = { id: 'UC_sciplora', snippet: { title: 'SciPlora' } };
  YT_HTTP_OVERRIDE_ = p5uHttp_;
  keys.forEach(function (k) { props.deleteProperty(k); });
  try {
    return p5Run_(PHASE5_UPLOAD_TESTS_, 'Phase 5 upload');
  } finally {
    YT_HTTP_OVERRIDE_ = null;
    keys.forEach(function (k, i) { if (before[i] === null) props.deleteProperty(k); else props.setProperty(k, before[i]); });
    try { folder.setTrashed(true); } catch (e) { /* ignore */ }
  }
}

var P5U_ = {}; // shared state between tests

/** Fake Google: records every request and answers from P5U_. */
function p5uHttp_(url, opts) {
  P5U_.calls.push({ url: url, opts: opts });
  var r = { code: 200, body: {}, headers: {} };
  if (url.indexOf('oauth2.googleapis.com/token') !== -1) r = P5U_.token;
  else if (url.indexOf('/channels?') !== -1) r.body = { items: P5U_.channel ? [P5U_.channel] : [] };
  else if (url.indexOf('uploadType=resumable') !== -1) r = P5U_.start || { code: 200, body: {}, headers: { Location: 'https://upload.example/?upload_id=S1' } };
  else if (url.indexOf('https://upload.example/') === 0) {
    r = opts.headers['Content-Range'] ? P5U_.check : P5U_.put;
    if (r === 'lost') throw new Error('Address unavailable: ' + url);
  }
  return { getResponseCode: function () { return r.code; }, getContentText: function () { return JSON.stringify(r.body); },
    getHeaders: function () { return r.headers || {}; } };
}

function p5uCount_(part) { return P5U_.calls.filter(function (c) { return c.url.indexOf(part) !== -1; }).length; }
function p5uLink_() { return 'https://drive.google.com/file/d/' + P5U_.video.getId() + '/view'; }
function p5uNonce_() { return JSON.parse(PropertiesService.getScriptProperties().getProperty(PROP_YT_UPLOAD_NONCE)).value; }
/** Runs the permission flow and returns the page shown to the owner. */
function p5uLogin_() {
  okData_(startYouTubeUploadAuth());
  return youTubeUploadCallback({ parameter: { nonce: p5uNonce_(), code: 'CODE1' } }).getContent();
}

var PHASE5_UPLOAD_TESTS_ = [

  ['Nothing works before the setup, and Google is not contacted', function () {
    var s = okData_(getYouTubeUploadStatus());
    assertEq_([s.configured, s.connected, s.channel].join(), 'false,,', 'status');
    assert_(/\/usercallback$/.test(s.redirectUri), 'redirect address');
    failMsg_(startYouTubeUploadAuth(), /not set up yet/, 'no client');
    failMsg_(uploadYouTubeTestVideo(p5uLink_()), /Allow uploads to YouTube/, 'no permission');
    assertEq_(P5U_.calls.length, 0, 'no request');
  }],

  ['The permission link asks for upload and read only, without the client secret', function () {
    var props = PropertiesService.getScriptProperties();
    props.setProperty(PROP_YT_CLIENT_ID, 'client-1');
    props.setProperty(PROP_YT_CLIENT_SECRET, 'SECRET1');
    failMsg_(startYouTubeUploadAuth(), /Sync YouTube first/, 'channel needed');
    okData_(connectYouTube('UC_sciplora'));
    var url = okData_(startYouTubeUploadAuth()).url;
    assert_(url.indexOf('https://accounts.google.com/') === 0, 'Google page');
    assert_(url.indexOf('SECRET1') === -1, 'no secret');
    assert_(decodeURIComponent(url).indexOf('scope=' + YT_UPLOAD_SCOPES_) !== -1, 'scopes');
    assertEq_(YT_UPLOAD_SCOPES_.split(' ').length, 2, 'two permissions');
  }],

  ['A wrong, reused or refused answer connects nothing', function () {
    var page = function (p) { return youTubeUploadCallback(p).getContent(); };
    okData_(startYouTubeUploadAuth());
    var nonce = p5uNonce_();
    assert_(/no longer valid/.test(page({ parameter: { nonce: 'wrong', code: 'C' } })), 'wrong');
    assert_(/no longer valid/.test(page({ parameter: { nonce: nonce, code: 'C' } })), 'link works once');
    assert_(/no longer valid/.test(page(null)), 'empty');
    okData_(startYouTubeUploadAuth());
    assert_(/not given/.test(page({ parameter: { nonce: p5uNonce_(), error: 'access_denied' } })), 'refused');
    assertEq_(okData_(getYouTubeUploadStatus()).connected, null, 'not connected');
    assertEq_(p5uCount_('/token'), 0, 'no token requested');
  }],

  ['Only the connected channel is accepted; another one is withdrawn again', function () {
    var right = P5U_.channel;
    P5U_.channel = { id: 'UC_other', snippet: { title: 'Klaps <b>' } };
    var html = p5uLogin_();
    assert_(/You chose/.test(html) && html.indexOf('<b>') === -1, 'explained and escaped');
    assertEq_(p5uCount_('/revoke'), 1, 'withdrawn at Google');
    assertEq_(okData_(getYouTubeUploadStatus()).connected, null, 'nothing stored');
    P5U_.channel = right;
    assert_(/Connected/.test(p5uLogin_()), 'right channel');
    var res = getYouTubeUploadStatus();
    assertEq_(okData_(res).connected.title, 'SciPlora', 'connected');
    assert_(!/SECRET1|REFRESH1|ACCESS1/.test(JSON.stringify(res)), 'no secret reaches the page');
  }],

  ['Only a Drive video of at most 50 MB is accepted', function () {
    failMsg_(uploadYouTubeTestVideo(''), /Paste the Google Drive link/, 'empty');
    failMsg_(uploadYouTubeTestVideo('https://example.com/a.mp4'), /Paste the Google Drive link/, 'other site');
    failMsg_(uploadYouTubeTestVideo('https://drive.google.com/file/d/doesnotexist123/view'), /not found/, 'missing');
    failMsg_(uploadYouTubeTestVideo('https://drive.google.com/file/d/' + P5U_.text.getId() + '/view'), /is not a video/, 'text file');
    assertEq_(p5uCount_('uploadType'), 0, 'nothing sent');
  }],

  ['A video is uploaded once, as private and made for kids', function () {
    var d = okData_(uploadYouTubeTestVideo(p5uLink_()), 'upload');
    assertEq_(d.videoId, 'UPLOADED001', 'id');
    var start = P5U_.calls.filter(function (c) { return c.url.indexOf('uploadType') !== -1; });
    assertEq_(start.length, 1, 'one session');
    var body = JSON.parse(start[0].opts.payload);
    assertEq_(body.status.privacyStatus, 'private', 'private');
    assertEq_(body.status.selfDeclaredMadeForKids, true, 'audience');
    assertEq_(start[0].opts.headers['X-Upload-Content-Length'], String(P5U_.video.getSize()), 'size');
    assertEq_(PropertiesService.getScriptProperties().getProperty(PROP_YT_UPLOAD_JOB), null, 'job closed');
    assertEq_(dbFindAll_('EPISODES').length + dbFindAll_('PUBLISHING').length, 0, 'no record written');
  }],

  ['After a lost connection, a retry finds the video instead of sending it twice', function () {
    P5U_.put = 'lost';
    var res = uploadYouTubeTestVideo(p5uLink_());
    failMsg_(res, /broke off/, 'reported');
    assert_(res.message.indexOf('upload_id') === -1, 'address not shown');
    var n = p5uCount_('uploadType');
    P5U_.check = { code: 503, body: {} };
    failMsg_(uploadYouTubeTestVideo(p5uLink_()), /code 503/, 'unknown outcome: nothing sent');
    P5U_.check = { code: 200, body: { id: 'UPLOADED002' } };
    var d = okData_(uploadYouTubeTestVideo(p5uLink_()), 'retry');
    assertEq_([d.videoId, d.recovered].join(), 'UPLOADED002,true', 'found');
    assertEq_(p5uCount_('uploadType'), n, 'no second upload');
    // Not arrived: a new upload starts.
    okFail_(uploadYouTubeTestVideo(p5uLink_()));
    P5U_.check = { code: 308, body: {} };
    P5U_.put = { code: 201, body: { id: 'UPLOADED003' } };
    assertEq_(okData_(uploadYouTubeTestVideo(p5uLink_())).videoId, 'UPLOADED003', 'sent again');
  }],

  ['Two uploads at the same time are refused', function () {
    var props = PropertiesService.getScriptProperties();
    props.setProperty(PROP_YT_UPLOAD_JOB, JSON.stringify({ session: 'https://upload.example/?upload_id=S2', size: 1, startedAt: Date.now(), interrupted: false }));
    failMsg_(uploadYouTubeTestVideo(p5uLink_()), /already running/, 'second');
    props.deleteProperty(PROP_YT_UPLOAD_JOB);
  }],

  ['Refusals from Google are explained', function () {
    P5U_.start = { code: 400, body: { error: { errors: [{ reason: 'uploadLimitExceeded' }] } } };
    failMsg_(uploadYouTubeTestVideo(p5uLink_()), /daily upload limit/, 'limit');
    P5U_.start = null;
    var token = P5U_.token;
    P5U_.token = { code: 400, body: { error: 'invalid_grant' } };
    failMsg_(uploadYouTubeTestVideo(p5uLink_()), /expired or was withdrawn/, 'expired');
    P5U_.token = token;
  }],

  ['Removing the permission withdraws it and stops uploads', function () {
    var n = p5uCount_('/revoke');
    assertEq_(okData_(disconnectYouTubeUpload()).connected, null, 'removed');
    assertEq_(p5uCount_('/revoke'), n + 1, 'withdrawn at Google');
    failMsg_(uploadYouTubeTestVideo(p5uLink_()), /Allow uploads to YouTube/, 'off');
    assert_(okData_(getYouTubeStatus()).channel !== null, 'reading numbers stays connected');
  }]
];

function okFail_(res) { assertEq_(res.success, false, 'should fail'); }
