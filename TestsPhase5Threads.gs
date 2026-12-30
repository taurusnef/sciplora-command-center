/**
 * TestsPhase5Threads.gs — tests for the automatic Threads posts.
 * -----------------------------------------------------------------------------
 * Two runs, because Apps Script stops after 6 minutes:
 *   runPhase5ThreadsTests()   template, start date, one post per episode, lost answers
 *   runPhase5ThreadsTests2()  turning off, held and refused videos, limits, token
 * Both are safe on the real project: temporary spreadsheet, fake
 * YouTube, fake Threads, captured email and no triggers. The Threads properties have
 * other names during tests (TEST_...), so the real token and records are never touched.
 * It proves our logic, not the real Threads.
 */

function runPhase5ThreadsTests() { return p5tRun_(PHASE5_THREADS_TESTS_, 'Phase 5 Threads (1/2)'); }
function runPhase5ThreadsTests2() { return p5tRun_(PHASE5_THREADS_TESTS2_, 'Phase 5 Threads (2/2)'); }

function p5tRun_(tests, label) {
  var mail = MAIL_SENDER_OVERRIDE_;
  P5T_ = { calls: [], containers: {}, posts: [], mails: [], fail: {}, status: null, account: { id: '17841400000000001', username: 'sciplora' }, token: 'THTOKEN1', renew: null, onPublish: null };
  THREADS_HTTP_OVERRIDE_ = p5tHttp_;
  MAIL_SENDER_OVERRIDE_ = function (to, subject, html, text) { P5T_.mails.push({ subject: subject, text: text }); };
  p5tClean_();
  try {
    // Apps Script kills a run after 6 minutes without restoring the YouTube channel, so stop in time.
    var stopAt = Date.now() + 4 * 60 * 1000;
    return p5Run_(tests.map(function (t) {
      return [t[0], function () { assert_(Date.now() < stopAt, 'not run: time limit'); t[1](); }];
    }), label);
  } finally {
    THREADS_HTTP_OVERRIDE_ = null;
    MAIL_SENDER_OVERRIDE_ = mail;
    p5tClean_();
  }
}

var P5T_ = {}; // shared state between tests

function p5tClean_() {
  var props = PropertiesService.getScriptProperties();
  Object.keys(props.getProperties()).forEach(function (k) { if (k.indexOf('TEST_SCIPLORA_THREADS') === 0) props.deleteProperty(k); });
}

/**
 * Fake Threads. fail.<step> = 'lost' (done, but the answer never arrives), 'down' (not done) or {code, body}.
 * Publishing one container twice gives the same post, as Threads documents.
 */
function p5tHttp_(url, opts) {
  P5T_.calls.push({ url: url, opts: opts });
  var step = /refresh_access_token/.test(url) ? 'renew' : /\/me\?/.test(url) ? 'me' : /threads_publish$/.test(url) ? 'publish' : /\/threads$/.test(url) ? 'create' : /fields=status/.test(url) ? 'status' : 'link';
  var fail = P5T_.fail[step];
  if (fail === 'down') throw new Error('Address unavailable: ' + url);
  var r = fail && fail.code ? fail : null;
  if (!r && step !== 'renew' && opts.headers.Authorization !== 'Bearer ' + P5T_.token) r = { code: 401, body: { error: { code: 190 } } };
  if (!r) {
    var id = (/v1\.0\/(\w+)/.exec(url) || [])[1];
    if (step === 'me') r = { code: 200, body: P5T_.account };
    if (step === 'create') {
      id = 'C' + (Object.keys(P5T_.containers).length + 1);
      P5T_.containers[id] = { form: opts.payload, post: '' };
      r = { code: 200, body: { id: id } };
    }
    if (step === 'status') r = { code: 200, body: { status: P5T_.status || (P5T_.containers[id].post ? 'PUBLISHED' : 'FINISHED') } };
    if (step === 'publish') {
      if (P5T_.onPublish) P5T_.onPublish();
      var c = P5T_.containers[opts.payload.creation_id];
      if (!c.post) { c.post = '1790000000000000' + (P5T_.posts.length + 1); P5T_.posts.push(c); }
      // Meta may send IDs as plain numbers with more digits than JavaScript can hold.
      r = { code: 200, raw: '{"id": ' + c.post + '}' };
    }
    if (step === 'link') r = { code: 200, body: { permalink: 'https://www.threads.com/@sciplora/post/ABC' } };
    if (step === 'renew') r = P5T_.renew || { code: 400, body: {} };
  }
  if (fail === 'lost') throw new Error('Address unavailable: ' + url);
  return { getResponseCode: function () { return r.code; }, getContentText: function () { return r.raw || JSON.stringify(r.body); } };
}

function p5tCount_(part) { return P5T_.calls.filter(function (c) { return c.url.indexOf(part) !== -1; }).length; }
function p5tIso_(minutes) { return new Date(Date.now() + minutes * 60000).toISOString(); }
function p5tJob_() { return okData_(runThreadsJob(), 'job'); }
function p5tRec_(id) { return thPost_(id); }
/** Pretends the feature was turned on an hour ago, so "now" is after the start. */
function p5tSince_(minutes) { var c = thConfig_(); c.enabledAt = p5tIso_(minutes); thWrite_(PROP_TH_CONFIG, c); }
function p5tAccount_(change) { var a = thAccount_(); Object.keys(change).forEach(function (k) { a[k] = change[k]; }); thWrite_(PROP_TH_ACCOUNT, a); }

var PHASE5_THREADS_TESTS_ = [

  ['Off by default: the job does nothing and Threads is not contacted', function () {
    var s = okData_(getThreadsStatus());
    assertEq_([s.enabled, s.hasToken, s.posts.length].join(), 'false,false,0', 'status');
    okData_(connectYouTube('UC_sciplora'));
    p5Upload_('OLDSHORT001', 'Kenapa Langit Biru? | SciPlora', '2026-01-01T03:00:00Z');
    okData_(refreshYouTube());
    assertEq_(p5tJob_().ran, false, 'job');
    failMsg_(setThreadsEnabled(true), /No Threads token yet/, 'no token');
    failMsg_(setThreadsEnabled('yes'), /on or off/, 'not a choice');
    failMsg_(sendThreadsTest(), /No Threads token yet/, 'no test');
    assertEq_(P5T_.calls.length, 0, 'no request');
  }],

  ['The template is filled in, and characters are counted like Threads does', function () {
    assertEq_(thRender_('{title}. {url} {title}', 'Kenapa Hujan? | SciPlora #shorts', 'U'), 'Kenapa Hujan? U Kenapa Hujan?', 'title cleaned, no "?."');
    assertEq_(thRender_('Episode {title}.', 'Pelangi', 'U'), 'Episode Pelangi.', 'full stop kept');
    assertEq_(thRender_('{title} {url}', '$& {url}', 'U'), '$& {url} U', 'a title is never treated as a placeholder');
    assertEq_([thCount_('Aku é'), thCount_('🌈'), thCount_('✈️'), thCount_('“a” – b')].join(), '5,4,6,7', 'count');
    var p = okData_(previewThreadsPost());
    assert_(p.ok && !p.sample && p.text.indexOf('episode Kenapa Langit Biru?\n') !== -1 && p.text.indexOf('https://www.youtube.com/shorts/OLDSHORT001') !== -1, p.text);
  }],

  ['A template that cannot work is refused', function () {
    failMsg_(saveThreadsTemplate(''), /cannot be empty/, 'empty');
    failMsg_(saveThreadsTemplate('Episode {title}'), /both \{title\} and \{url\}/, 'no link');
    failMsg_(saveThreadsTemplate('{title} {url} {nama}'), /Unknown placeholder \{nama\}/, 'unknown');
    failMsg_(saveThreadsTemplate('{title} {url} ' + new Array(500).join('a')), /limit is 500/, 'too long');
    assertEq_(okData_(saveThreadsTemplate('Baru: {title}\n{url}')).template, 'Baru: {title}\n{url}', 'saved');
    okData_(saveThreadsTemplate(TH_TEMPLATE_));
  }],

  ['The topic is checked, stored and kept when only the template is saved', function () {
    failMsg_(saveThreadsTemplate(TH_TEMPLATE_, 'Ibu & Anak'), /period or &/, 'ampersand');
    failMsg_(saveThreadsTemplate(TH_TEMPLATE_, 'sci.plora'), /period or &/, 'period');
    failMsg_(saveThreadsTemplate(TH_TEMPLATE_, new Array(52).join('a')), /at most 50/, 'too long');
    failMsg_(saveThreadsTemplate(TH_TEMPLATE_, { a: 1 }), /must be text/, 'type');
    assertEq_(okData_(getThreadsStatus()).topic, '', 'nothing stored');
    assertEq_(okData_(saveThreadsTemplate(TH_TEMPLATE_, ' #Parenting Threads ')).topic, 'Parenting Threads', 'saved');
    assertEq_(okData_(saveThreadsTemplate(TH_TEMPLATE_)).topic, 'Parenting Threads', 'kept');
    assertEq_(okData_(saveThreadsTemplate(TH_TEMPLATE_, '')).topic, '', 'cleared');
  }],

  ['Turning on needs a working token, and the token never reaches the page', function () {
    thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'WRONG');
    failMsg_(setThreadsEnabled(true), /no longer accepts the token/, 'wrong token');
    assertEq_(okData_(getThreadsStatus()).enabled, false, 'still off');
    thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'THTOKEN1');
    var res = setThreadsEnabled(true);
    var s = okData_(res);
    assertEq_([s.enabled, s.username, s.tokenProblem].join(), 'true,sciplora,', 'on');
    assert_(JSON.stringify(res).indexOf('THTOKEN1') === -1, 'token hidden');
    assert_(P5T_.calls.every(function (c) { return c.url.indexOf('THTOKEN1') === -1; }), 'token in the header, not in the address');
  }],

  ['Episodes from before the start are never posted', function () {
    p5tSince_(-60);
    var d = p5tJob_();
    assertEq_([d.ran, d.posted, d.problem].join(), 'true,0,', 'job');
    // An old video marked as published by hand today: only YouTube knows its real date.
    p5Upload_('OLDSHORT002', 'Kenapa Es Mencair?', '2026-01-02T03:00:00Z');
    var ep = okData_(createEpisode({ title: 'Es lama', status: 'READY TO PUBLISH' })).episode_id;
    var pub = okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'READY' })).publication_id;
    okData_(markAsPublished(pub, 'https://www.youtube.com/shorts/OLDSHORT002'));
    assertEq_(p5tJob_().posted, 0, 'old video');
    assertEq_(p5tRec_('OLDSHORT002').state, 'skipped', 'remembered');
    assertEq_(p5tCount_('/threads'), 0, 'nothing created');
  }],

  ['A new Short is found and posted once, with text and link', function () {
    p5Upload_('NEWSHORT001', 'Kenapa Balon Terbang? 🎈 | SciPlora', p5tIso_(-10));
    var snaps = dbFindAll_('ANALYTICS').length;
    var d = p5tJob_();
    assertEq_([d.posted, d.problem].join(), '1,', 'posted');
    assertEq_(dbFindAll_('ANALYTICS').length, snaps, 'the 15-minute run saves no numbers');
    var form = P5T_.posts[0].form;
    assertEq_([form.media_type, form.link_attachment].join(), 'TEXT,https://www.youtube.com/shorts/NEWSHORT001', 'form');
    assert_(/episode Kenapa Balon Terbang\? 🎈\.\n/.test(form.text) && form.text.indexOf(form.link_attachment) !== -1, form.text);
    var rec = p5tRec_('NEWSHORT001');
    assertEq_([rec.state, rec.post, rec.link].join(), 'posted,17900000000000001,https://www.threads.com/@sciplora/post/ABC', 'ID kept exactly');
    var log = dbFindAll_('ACTIVITY_LOG', { action: 'postToThreads' });
    assertEq_([log.length, log[0].entity_id, log[0].result].join(), '1,' + rec.episode + ',SUCCESS', 'logged');
    p5tJob_();
    assertEq_(P5T_.posts.length, 1, 'second run');
  }],

  ['Another video for the same episode makes no second post', function () {
    var ep = p5tRec_('NEWSHORT001').episode;
    var pub = dbFindAll_('PUBLISHING', { episode_id: ep, platform: 'YOUTUBE' })[0];
    p5Upload_('NEWSHORT01B', 'Kenapa Balon Terbang? (baru)', p5tIso_(-9));
    dbUpdate_('PUBLISHING', pub.publication_id, { post_url: 'https://www.youtube.com/shorts/NEWSHORT01B', platform_post_id: 'NEWSHORT01B', published_at: p5tIso_(-9) });
    P5_.uploads = P5_.uploads.filter(function (id) { return id !== 'NEWSHORT001'; });
    p5tJob_();
    assertEq_(P5T_.posts.length, 1, 'one per episode');
  }],

  ['Answer to publishing lost: the next run finds the same post', function () {
    p5Upload_('NEWSHORT002', 'Kenapa Bulan Bersinar?', p5tIso_(-8));
    P5T_.fail = { publish: 'lost' };
    assert_(/No connection to Threads/.test(p5tJob_().problem), 'reported');
    assertEq_([P5T_.posts.length, p5tRec_('NEWSHORT002').state].join(), '2,waiting', 'on Threads, not confirmed here');
    P5T_.fail = {};
    var made = p5tCount_('01/threads');
    assertEq_(p5tJob_().posted, 1, 'confirmed');
    assertEq_([P5T_.posts.length, p5tRec_('NEWSHORT002').post].join(), '2,17900000000000002', 'no second post');
    assertEq_(p5tCount_('01/threads') - made, 1, 'published again with the same container, no new container');
  }],

  ['Answer to creating lost, or no connection: nothing is published twice', function () {
    p5Upload_('NEWSHORT003', 'Kenapa Laut Asin?', p5tIso_(-7));
    P5T_.fail = { create: 'lost' };
    p5tJob_();
    P5T_.fail = { create: 'down' };
    p5tJob_();
    assertEq_(P5T_.posts.length, 2, 'nothing yet');
    P5T_.fail = {};
    p5tJob_();
    assertEq_(P5T_.posts.length, 3, 'one post');
    assert_(P5T_.posts.filter(function (p) { return /NEWSHORT003/.test(p.form.text); }).length === 1, 'once');
  }],

  ['Unknown outcome and an expired container: the owner decides', function () {
    p5Upload_('NEWSHORT004', 'Kenapa Daun Hijau?', p5tIso_(-6));
    P5T_.fail = { publish: 'down' };
    p5tJob_();
    P5T_.fail = {};
    P5T_.status = 'EXPIRED';
    assert_(/did not confirm/.test(p5tJob_().problem), 'reported');
    P5T_.status = null;
    p5tJob_();
    assertEq_([P5T_.posts.length, p5tRec_('NEWSHORT004').state].join(), '3,failed', 'not sent again by itself');
    assertEq_(okData_(getThreadsStatus()).posts.filter(function (p) { return p.video_id === 'NEWSHORT004'; })[0].unconfirmed, true, 'the page asks first');
    failMsg_(retryThreadsPost('NEWSHORT003'), /Only a failed post/, 'a finished post cannot be repeated');
    failMsg_(retryThreadsPost('x'), /Invalid video ID/, 'bad ID');
    okData_(retryThreadsPost('NEWSHORT004'));
    assertEq_([p5tJob_().posted, P5T_.posts.length].join(), '1,4', 'after the owner agreed');
  }],

  ['Two runs at the same time make one post', function () {
    p5Upload_('NEWSHORT005', 'Kenapa Semut Berbaris?', p5tIso_(-5));
    var inner = null;
    P5T_.onPublish = function () { P5T_.onPublish = null; inner = runThreadsJob(); };
    assertEq_(p5tJob_().posted, 1, 'first run');
    assert_(inner && okData_(inner).ran === false && /Another Threads run/.test(inner.message), 'second run steps back');
    assertEq_(P5T_.posts.length, 5, 'one post');
    // A run that Apps Script stopped leaves its mark; it ends by itself.
    thWrite_(PROP_TH_RUN, { id: 'dead', until: Date.now() - 1 });
    assertEq_(p5tJob_().ran, true, 'old mark ignored');
  }]
];

var PHASE5_THREADS_TESTS2_ = [

  ['Start: connected and on for an hour', function () {
    okData_(connectYouTube('UC_sciplora'));
    thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'THTOKEN1');
    okData_(setThreadsEnabled(true));
    p5tSince_(-60);
  }],

  ['Turned off while a post is being prepared: it is not published', function () {
    p5Upload_('NEWSHORT006', 'Kenapa Kucing Tidur?', p5tIso_(-4));
    P5T_.status = 'IN_PROGRESS';
    p5tJob_();
    assertEq_(p5tRec_('NEWSHORT006').state, 'waiting', 'prepared');
    okData_(setThreadsEnabled(false));
    P5T_.status = null;
    assertEq_(p5tJob_().ran, false, 'off');
    okData_(setThreadsEnabled(true));
    p5tJob_();
    assertEq_([p5tRec_('NEWSHORT006').state, P5T_.posts.length].join(), 'skipped,0', 'a Short from before the new start is not posted later');
    p5tSince_(-60);
  }],

  ['A held Short waits for the owner and is posted only after it is recorded', function () {
    var ep = okData_(createEpisode({ title: 'Rencana lain', status: 'READY TO PUBLISH' })).episode_id;
    var pub = okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'DRAFT' })).publication_id;
    p5Upload_('NEWSHORT007', 'Judul yang tidak cocok', p5tIso_(-3));
    p5tJob_();
    assertEq_([P5T_.posts.length, p5tRec_('NEWSHORT007')].join(), '0,', 'held');
    okData_(updatePublication(pub, { status: 'CANCELLED' }));
    assertEq_(p5tJob_().posted, 1, 'recorded, then posted');
  }],

  ['Private and foreign videos are not posted', function () {
    var add = function (id, title) {
      var ep = okData_(createEpisode({ title: title, status: 'READY TO PUBLISH' })).episode_id;
      okData_(markAsPublished(okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'READY' })).publication_id, 'https://www.youtube.com/shorts/' + id));
    };
    p5Upload_('PRIVATE0001', 'Privat', p5tIso_(-3), { privacy: 'private' });
    p5Upload_('FOREIGN0001', 'Channel lain', p5tIso_(-3), { channelId: 'UC_other' });
    add('PRIVATE0001', 'Privat'); add('FOREIGN0001', 'Lain');
    var n = P5T_.posts.length;
    p5tJob_();
    assertEq_(P5T_.posts.length, n, 'nothing posted');
    assertEq_([p5tRec_('PRIVATE0001'), p5tRec_('FOREIGN0001').state].join(), ',skipped', 'private is looked at again later');
    delete P5_.videos.PRIVATE0001;
  }],

  ['A long video is posted once with its normal link and does not become an episode', function () {
    p5Upload_('OLDLONG0001', 'Video panjang lama', '2026-01-03T03:00:00Z', { duration: 'PT12M' });
    p5Upload_('LONGVIDEO01', 'Petualangan Air | SciPlora', p5tIso_(-3), { duration: 'PT12M5S' });
    p5Upload_('LONGVIDEO02', 'Petualangan Angin', p5tIso_(-2), { duration: 'PT1H' });
    var n = P5T_.posts.length, episodes = dbFindAll_('EPISODES').length;
    P5T_.fail = { publish: 'lost' };
    p5tJob_();
    P5T_.fail = {};
    p5tJob_();
    p5tJob_();
    assertEq_(P5T_.posts.length - n, 2, 'one post each, also after a lost answer; the old one is not posted');
    var form = P5T_.posts[n].form;
    assertEq_(form.link_attachment, 'https://www.youtube.com/watch?v=LONGVIDEO01', 'link');
    assert_(form.text.indexOf('episode Petualangan Air.\n') !== -1 && form.text.indexOf(form.link_attachment) !== -1, form.text);
    assertEq_(dbFindAll_('EPISODES').length, episodes, 'no episode');
    assertEq_(okData_(getThreadsStatus()).posts.filter(function (p) { return p.video_id === 'LONGVIDEO02'; })[0].title, 'Petualangan Angin', 'title in Settings');
  }],

  ['A long video recorded as an episode by hand is posted once', function () {
    p5Upload_('LONGVIDEO03', 'Eksperimen Balon', p5tIso_(-2), { duration: 'PT8M' });
    okData_(saveThreadsTemplate(TH_TEMPLATE_, 'Parenting Threads'));
    var ep = okData_(createEpisode({ title: 'Eksperimen Balon', status: 'READY TO PUBLISH' })).episode_id;
    okData_(markAsPublished(okData_(createPublication({ episode_id: ep, platform: 'YOUTUBE', status: 'READY' })).publication_id, 'https://www.youtube.com/watch?v=LONGVIDEO03'));
    var n = P5T_.posts.length;
    p5tJob_(); p5tJob_();
    assertEq_([P5T_.posts.length - n, P5T_.posts[n].form.link_attachment].join(), '1,https://www.youtube.com/watch?v=LONGVIDEO03', 'once');
    assertEq_(P5T_.posts[n].form.topic_tag, 'Parenting Threads', 'chosen topic');
    okData_(saveThreadsTemplate(TH_TEMPLATE_, ''));
  }],

  ['A live stream or premiere waits until it is over', function () {
    p5Upload_('LIVEVIDEO01', 'Tayang perdana', p5tIso_(-2), { duration: 'PT10M' });
    P5_.videos.LIVEVIDEO01.snippet.liveBroadcastContent = 'upcoming';
    var n = P5T_.posts.length;
    p5tJob_();
    assertEq_([P5T_.posts.length - n, p5tRec_('LIVEVIDEO01')].join(), '0,', 'waits');
    P5_.videos.LIVEVIDEO01.snippet.liveBroadcastContent = 'none';
    assertEq_(p5tJob_().posted, 1, 'afterwards');
  }],

  ['A text over 500 characters is refused, not cut off', function () {
    okData_(saveThreadsTemplate('{title} {url} ' + new Array(430).join('a')));
    p5Upload_('NEWSHORT008', 'Kenapa Gajah Punya Belalai yang Sangat Panjang Sekali?', p5tIso_(-2));
    var n = P5T_.posts.length;
    assert_(/limit is 500/.test(p5tJob_().problem), 'message');
    assertEq_([P5T_.posts.length - n, p5tRec_('NEWSHORT008').state].join(), '0,failed', 'not posted');
    okData_(saveThreadsTemplate(TH_TEMPLATE_));
    okData_(retryThreadsPost('NEWSHORT008'));
    assertEq_(p5tJob_().posted, 1, 'after shortening');
  }],

  ['Refusals: three for one post, but limits and outages keep waiting', function () {
    p5Upload_('NEWSHORT009', 'Kenapa Api Panas?', p5tIso_(-1));
    P5T_.fail = { create: { code: 429, body: {} } };
    for (var i = 0; i < 4; i++) p5tJob_();
    assertEq_(p5tRec_('NEWSHORT009').state, 'waiting', 'limit');
    var logs = dbFindAll_('ACTIVITY_LOG', { action: 'runThreadsJob' }).filter(function (l) { return /limit is reached/.test(l.error_message); });
    assertEq_(logs.length, 1, 'the same problem is logged once');
    P5T_.fail = { create: { code: 400, body: { error: { code: 100 } } } };
    for (var k = 0; k < 3; k++) p5tJob_();
    assertEq_(p5tRec_('NEWSHORT009').state, 'failed', 'refused');
    P5T_.fail = {};
  }],

  ['The token is renewed weekly; a token typed in the meantime wins', function () {
    var n = p5tCount_('refresh_access_token');
    p5tJob_();
    assertEq_(p5tCount_('refresh_access_token'), n, 'too new');
    p5tAccount_({ seenAt: Date.now() - 26 * 3600000 });
    P5T_.renew = { code: 200, body: { access_token: 'THTOKEN2', expires_in: 5184000 } };
    var http = THREADS_HTTP_OVERRIDE_;
    THREADS_HTTP_OVERRIDE_ = function (url, opts) { var r = http(url, opts); if (/refresh_access/.test(url)) P5T_.token = 'THTOKEN2'; return r; };
    assertEq_(p5tJob_().problem, '', 'renewed');
    THREADS_HTTP_OVERRIDE_ = http;
    assertEq_(thToken_(), 'THTOKEN2', 'stored');
    var s = okData_(getThreadsStatus());
    assertEq_([s.username, s.tokenDaysLeft >= 59].join(), 'sciplora,true', 'account kept, end date known');
    p5tJob_();
    assertEq_(p5tCount_('refresh_access_token'), n + 1, 'not every run');
    p5tAccount_({ refreshedAt: Date.now() - 8 * TH_DAY_MS_, triedAt: 0 });
    THREADS_HTTP_OVERRIDE_ = function (url, opts) { if (/refresh_access/.test(url)) thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'TYPED'); return http(url, opts); };
    p5tJob_();
    THREADS_HTTP_OVERRIDE_ = http;
    assertEq_(thToken_(), 'TYPED', 'not overwritten');
    thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'THTOKEN2');
    okData_(checkThreadsConnection());
  }],

  ['A failed renewal warns: in Settings, in the log and with one email a day', function () {
    P5T_.mails = [];
    P5T_.renew = { code: 500, body: {} };
    p5tAccount_({ refreshedAt: Date.now() - 8 * TH_DAY_MS_, expiresAt: Date.now() + 50 * TH_DAY_MS_, triedAt: 0, mailedAt: 0 });
    p5tJob_();
    assert_(/did not renew/.test(okData_(getThreadsStatus()).tokenProblem), 'Settings');
    assertEq_(P5T_.mails.length, 0, 'one outage with 50 days left: no email');
    p5tAccount_({ expiresAt: Date.now() + 10 * TH_DAY_MS_, triedAt: 0 });
    p5tJob_();
    p5tJob_();
    assertEq_(P5T_.mails.length, 1, 'one email');
    assert_(/ends in (9|10) day/.test(P5T_.mails[0].text), P5T_.mails[0].text);
    p5tAccount_({ triedAt: 0 });
    p5tJob_();
    assertEq_(P5T_.mails.length, 1, 'at most once a day');
    assert_(dbFindAll_('ACTIVITY_LOG', { action: 'refreshThreadsToken', result: 'FAILURE' }).length === 3, 'log');
  }],

  ['A token that stops working keeps the post waiting and warns', function () {
    p5tAccount_({ mailedAt: 0, triedAt: Date.now() });
    p5Upload_('NEWSHORT010', 'Kenapa Ikan Berenang?', p5tIso_(-1));
    P5T_.token = 'OTHER';
    assert_(/no longer accepts the token/.test(p5tJob_().problem), 'reported');
    assertEq_([p5tRec_('NEWSHORT010').state, P5T_.mails.length].join(), 'waiting,2', 'waiting and emailed');
    P5T_.token = 'THTOKEN3';
    thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'THTOKEN3');
    assertEq_(p5tJob_().posted, 1, 'posted with the new token');
  }],

  ['A token of another account stops everything', function () {
    p5Upload_('NEWSHORT011', 'Kenapa Burung Terbang?', p5tIso_(-1));
    P5T_.account = { id: '17841400000000099', username: 'lain' };
    P5T_.token = 'THTOKEN4';
    thProps_().setProperty(thKey_(PROP_TH_TOKEN), 'THTOKEN4');
    var n = P5T_.posts.length;
    assert_(/belongs to @lain/.test(p5tJob_().problem), 'reported');
    assertEq_(P5T_.posts.length, n, 'nothing posted');
    P5T_.account = { id: '17841400000000001', username: 'sciplora' };
    okData_(checkThreadsConnection());
    assertEq_(p5tJob_().posted, 1, 'right account');
  }],

  ['The test post is separate, works while off, and is not doubled either', function () {
    okData_(setThreadsEnabled(false));
    var n = P5T_.posts.length;
    P5T_.fail = { publish: 'lost' };
    failMsg_(sendThreadsTest(), /No connection/, 'answer lost');
    P5T_.fail = {};
    okData_(saveThreadsTemplate(TH_TEMPLATE_, 'Mom Threads'));
    var s = okData_(sendThreadsTest());
    assertEq_([P5T_.posts.length - n, s.test.state, s.enabled].join(), '1,posted,false', 'one test post, still off');
    assert_(/^Post uji/.test(P5T_.posts[n].form.text), 'marked as a test');
    assertEq_(P5T_.posts[n].form.topic_tag, undefined, 'prepared before the topic was chosen');
    okData_(sendThreadsTest());
    assertEq_(P5T_.posts[n + 1].form.topic_tag, 'Mom Threads', 'the topic goes with the test post');
    okData_(saveThreadsTemplate(TH_TEMPLATE_, ''));
    assert_(s.posts.every(function (p) { return p.video_id !== 'TEST'; }), 'not in the episode list');
  }],

  ['No token in the log or in any answer', function () {
    var all = JSON.stringify([dbFindAll_('ACTIVITY_LOG'), getThreadsStatus(), P5T_.mails]);
    assert_(!/THTOKEN|TYPED/.test(all), 'hidden');
  }]
];
