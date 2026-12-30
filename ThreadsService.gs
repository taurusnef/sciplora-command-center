/**
 * ThreadsService.gs — one Threads post per new YouTube video, Short or long (template text + link).
 * -----------------------------------------------------------------------------
 * Public:
 *   getThreadsStatus()          everything the Settings card shows; no network
 *   checkThreadsConnection()    asks Threads whose token this is
 *   saveThreadsTemplate(text, topic)   stores the template and the topic
 *   previewThreadsPost(text)    fills a template with the latest episode; sends nothing
 *   setThreadsEnabled(on)       turns the feature and its own 15-minute trigger on or off
 *   sendThreadsTest()           one real, public test post
 *   retryThreadsPost(videoId)   queues a failed post again
 *   runThreadsJob()             trigger handler
 *
 * OFF by default: without setThreadsEnabled(true) nothing contacts Threads by itself.
 *
 * At most one post per video and per episode:
 *   - a record per video is written before Threads is contacted, and only one run works at a time;
 *   - a post is made in two steps. Creating the container shows nothing on Threads. Publishing the
 *     same container again returns the existing post instead of a second one (Threads documentation),
 *     so after a lost answer the same container is asked about and used, never a new one.
 *
 * Only videos that YouTube says went public after the feature was turned on are posted. Shorts are
 * episodes in the dashboard. Longer videos are not: they are read from the channel and only get a
 * Threads record. Live streams and premieres wait until they are over.
 *
 * The token is typed by the owner in Script Properties. It is never returned to the page and
 * never logged. Test suites use other property names, so they cannot touch the real token.
 */

/** Script Properties. Always go through thKey_(). One THREADS_POST_ record per video. */
var PROP_TH_TOKEN = 'SCIPLORA_THREADS_TOKEN';
var PROP_TH_CONFIG = 'SCIPLORA_THREADS_CONFIG';   // {enabled, enabledAt, userId, template, topic}
var PROP_TH_ACCOUNT = 'SCIPLORA_THREADS_ACCOUNT'; // {hash, seenAt, userId, username, refreshedAt, expiresAt, triedAt, problem, mailedAt}
var PROP_TH_RUN = 'SCIPLORA_THREADS_RUN';         // {id, until}: the run that is working now
var PROP_TH_LAST = 'SCIPLORA_THREADS_LAST_RUN';   // {at, message, problem}
var PROP_TH_POST = 'SCIPLORA_THREADS_POST_';
var TH_TEST_KEY_ = 'TEST';

/** Not in TRIGGER_HANDLERS, so the daily and weekly trigger buttons never touch it. */
var TH_TRIGGER_HANDLER_ = 'runThreadsJob';
var TH_TRIGGER_MINUTES_ = 15;

var TH_API_ = 'https://graph.threads.com/';
var TH_TEXT_MAX_ = 500;
var TH_TOPIC_MAX_ = 50;
var TH_WAIT_MS_ = 30 * 1000;               // Threads advises about 30 seconds before publishing.
var TH_RUN_MS_ = 7 * 60 * 1000;            // Apps Script stops a run after 6 minutes.
var TH_DAY_MS_ = 24 * 60 * 60 * 1000;
var TH_REFRESH_MS_ = 7 * TH_DAY_MS_;       // A token lives 60 days, so there are many chances to refresh it.
var TH_WARN_DAYS_ = 14;
var TH_MAX_REFUSALS_ = 3;

var TH_TEMPLATE_ = [
  'Hi, teman-teman!',
  'Ada episode baru dari SciPlora!',
  'Kali ini Phoebe akan mengajak kalian menjelajahi dunia sains melalui episode {title}.',
  'Yuk, belajar sambil bermain dan menemukan hal-hal menarik bersama Phoebe!',
  'Tonton episode lengkapnya di sini: {url}',
  '#SciPlora #PlayExploreDiscover #ScienceForKids'
].join('\n');

/** Tests and the local preview replace UrlFetchApp.fetch with a fake. */
var THREADS_HTTP_OVERRIDE_ = null;

/* ============================== Public API ============================== */

function getThreadsStatus() {
  return apiCall_('getThreadsStatus', function () {
    getDatabase_();
    return thStatus_();
  });
}

function checkThreadsConnection() {
  return apiCall_('checkThreadsConnection', function () {
    getDatabase_();
    var acc = thConnect_();
    return respond_(thStatus_(), 'Connected to @' + acc.username + '.');
  });
}

/** @param {string=} topic one topic or community name for every post; '' = none, left out = unchanged */
function saveThreadsTemplate(text, topic) {
  return apiCall_('saveThreadsTemplate', function () {
    getDatabase_();
    var t = thTemplateRule_(text);
    var tag = topic === undefined || topic === null ? null : thTopicRule_(topic);
    withLock_(function () {
      var cfg = thConfig_();
      cfg.template = t;
      if (tag !== null) cfg.topic = tag;
      thWrite_(PROP_TH_CONFIG, cfg);
    });
    logActivity_('saveThreadsTemplate', 'SYSTEM', '', 'Threads template and topic saved.', 'SUCCESS');
    return respond_(thStatus_(), 'Saved.');
  });
}

/** @return data: { text, count, limit, ok, title, sample } sample = no published episode yet */
function previewThreadsPost(text) {
  return apiCall_('previewThreadsPost', function () {
    getDatabase_();
    return thPreview_(text === undefined || text === null ? thConfig_().template : thTemplateRule_(text));
  });
}

function setThreadsEnabled(on) {
  return apiCall_('setThreadsEnabled', function () {
    getDatabase_();
    if (on !== true && on !== false) throw new ValidationError('Choose on or off.');
    if (!on) {
      withLock_(function () {
        var cfg = thConfig_();
        cfg.enabled = false;
        thWrite_(PROP_TH_CONFIG, cfg); // first, so a run that is working now stops before publishing
        thRemoveTrigger_();
      });
      logActivity_('setThreadsEnabled', 'SYSTEM', '', 'Automatic Threads posts turned off.', 'SUCCESS');
      return respond_(thStatus_(), 'Automatic Threads posts are off.');
    }
    if (thConfig_().enabled && thTriggerInstalled_()) return respond_(thStatus_(), 'Automatic Threads posts are already on.');
    if (!ytReadProp_(PROP_YT_CHANNEL)) throw new ValidationError('Connect the channel in Analytics → Sync YouTube first.');
    var acc = thConnect_();
    withLock_(function () {
      var cfg = thConfig_();
      thTemplateRule_(cfg.template);
      thInstallTrigger_();
      // A missing trigger is repaired without moving the start, so no episode in between is lost.
      if (!cfg.enabled) cfg.enabledAt = nowIso_();
      cfg.enabled = true;
      cfg.userId = acc.userId;
      thWrite_(PROP_TH_CONFIG, cfg);
    });
    logActivity_('setThreadsEnabled', 'SYSTEM', '', 'Automatic Threads posts turned on for @' + acc.username + '.', 'SUCCESS');
    return respond_(thStatus_(), 'On. Videos that go public from now on are posted to @' + acc.username + '.');
  });
}

/** A real, public post. It is not linked to an episode and works while the feature is off. */
function sendThreadsTest() {
  return apiCall_('sendThreadsTest', function () {
    getDatabase_();
    var acc = thConnect_();
    var res = thWithRun_(function () {
      var rec = thPost_(TH_TEST_KEY_);
      // An unfinished test is continued; only a finished one makes room for a new post.
      if (!rec || rec.state !== 'waiting') {
        var latest = thLatest_();
        rec = { video: TH_TEST_KEY_, episode: '', state: 'waiting', url: latest ? latest.url : '', at: nowIso_() };
        thSavePost_(rec);
      }
      return thSend_(rec, acc, 'Post uji dari SciPlora Command Center. Boleh dihapus.' + (rec.url ? '\n' + rec.url : ''),
        function () { return true; });
    });
    if (!res) throw new ValidationError('Another Threads run is working. Try again in a few minutes.');
    if (res.state === 'failed') throw new ValidationError(res.error);
    return respond_(thStatus_(), res.state === 'posted' ? 'Test post published on @' + acc.username + '.'
      : 'Threads is still preparing the test post. Press the button again in a minute; no second post is made.');
  });
}

function retryThreadsPost(videoId) {
  return apiCall_('retryThreadsPost', function () {
    getDatabase_();
    var id = String(videoId || '');
    if (!YT_VIDEO_ID_RE_.test(id)) throw new ValidationError('Invalid video ID.');
    withLock_(function () {
      var cfg = thConfig_();
      if (!cfg.enabled) throw new ValidationError('Turn automatic Threads posts on first.');
      var rec = thPost_(id);
      if (!rec || rec.state !== 'failed') throw new ValidationError('Only a failed post can be tried again.');
      if (!thAfter_(rec.publishedAt, cfg.enabledAt)) throw new ValidationError('This video went public before automatic posts were turned on. Post it by hand.');
      thSavePost_({ video: rec.video, episode: rec.episode, publishedAt: rec.publishedAt, state: 'waiting', title: rec.title, url: rec.url, at: nowIso_() });
    });
    return respond_(thStatus_(), 'Queued. It is posted within about ' + TH_TRIGGER_MINUTES_ + ' minutes.');
  });
}

/** Trigger handler. Problems are kept for the Settings card and logged once, not every 15 minutes. */
function runThreadsJob() {
  return apiCall_('runThreadsJob', function () {
    getDatabase_();
    if (!thConfig_().enabled) return respond_({ ran: false, posted: 0 }, 'Automatic Threads posts are off.');
    var out = thWithRun_(thJob_);
    if (!out) return respond_({ ran: false, posted: 0 }, 'Another Threads run is working.');
    var last = thRead_(PROP_TH_LAST) || {};
    if (out.problem && out.problem !== last.problem) logActivity_('runThreadsJob', 'SYSTEM', '', 'Threads run had a problem', 'FAILURE', out.problem);
    thWrite_(PROP_TH_LAST, { at: nowIso_(), message: out.posted ? out.posted + ' post(s) published.' : 'Nothing new to post.', problem: out.problem });
    return respond_({ ran: true, posted: out.posted, problem: out.problem }, out.problem || (out.posted + ' post(s) published.'));
  });
}

/* ============================== Job ============================== */

function thJob_() {
  var out = { posted: 0, problem: '' };
  var longer = [];
  // Detection first. A YouTube problem must not stop posts that are already waiting.
  try { longer = ytRefresh_(YT_IMPORT_CHUNK_, [], true).longer || []; } catch (e) { out.problem = thMessage_(e); }
  try {
    var acc = thAccount_();
    thKeepToken_(acc);
    if (!acc.userId) acc = thConnect_();
    if (acc.userId !== thConfig_().userId) {
      throw new ValidationError('The token belongs to @' + acc.username + ', another account than the one automatic posts were turned on for. Turn them off and on again to confirm.');
    }
    thQueue_(longer).forEach(function (rec) {
      var res = thSendEpisode_(rec, acc);
      if (res.state === 'posted') out.posted++;
      if (res.state === 'failed') out.problem = res.error;
    });
  } catch (e) {
    out.problem = thMessage_(e);
    if (e.thToken) thWarnToken_(e.message);
  }
  return out;
}

/** Unfinished posts, then at most one new video per run, oldest first. */
function thQueue_(longer) {
  var records = thPosts_();
  var waiting = records.filter(function (r) { return r.state === 'waiting' && r.video !== TH_TEST_KEY_; });
  var fresh = thClaimNext_(longer);
  return fresh ? waiting.concat(fresh) : waiting;
}

function thClaimNext_(longer) {
  var cfg = thConfig_();
  var candidates = thCandidates_(cfg, longer);
  if (!candidates.length) return null;
  var channel = ytReadProp_(PROP_YT_CHANNEL);
  // The record's date can be typed by hand, for example for an old video. YouTube's own answer decides.
  var videos = {};
  var ids = candidates.slice(0, YT_BATCH_).map(function (c) { return c.video; });
  (ytCall_(function () { return ytClient_().videos(ids); }).items || []).forEach(function (v) { videos[v.id] = v; });
  for (var i = 0; i < ids.length; i++) {
    var c = candidates[i], v = videos[c.video];
    // Not public right now: no record, so it is looked at again next time.
    if (!v || !v.status || v.status.privacyStatus !== 'public' || !v.snippet || !v.snippet.publishedAt) continue;
    var seconds = ytSeconds_(v.contentDetails && v.contentDetails.duration);
    // A live stream or premiere that is not over yet has no video to watch: look again next time.
    var live = v.snippet.liveBroadcastContent;
    if (!seconds || live === 'live' || live === 'upcoming') continue;
    var reason = '';
    if (!channel || v.snippet.channelId !== channel.id) reason = 'The video is not on the connected channel.';
    else if (!thAfter_(v.snippet.publishedAt, cfg.enabledAt)) reason = 'The video was public before automatic posts were turned on.';
    c.publishedAt = v.snippet.publishedAt;
    c.url = seconds > YT_SHORT_MAX_SECONDS_ ? 'https://www.youtube.com/watch?v=' + c.video : thUrl_(c.video);
    c.state = reason ? 'skipped' : 'waiting';
    c.error = reason;
    c.at = nowIso_();
    var claimed = withLock_(function () {
      if (thTaken_(c)) return false;
      thSavePost_(c);
      return true;
    });
    if (claimed && !reason) return c;
  }
  return null;
}

/** Published YouTube records and longer videos after the start date without a Threads record, oldest first. */
function thCandidates_(cfg, longer) {
  var episodes = {};
  dbFindAll_('EPISODES').forEach(function (e) { episodes[e.episode_id] = true; });
  var taken = {};
  thPosts_().forEach(function (r) { taken[r.video] = true; if (r.episode) taken[r.episode] = true; });
  var episodic = dbFindAll_('PUBLISHING', { platform: 'YOUTUBE', status: 'PUBLISHED' }).filter(function (p) {
    var id = ytVideoId_(p);
    return id && episodes[p.episode_id] && !taken[id] && !taken[p.episode_id] && thAfter_(p.published_at, cfg.enabledAt);
  }).map(function (p) { return { video: ytVideoId_(p), episode: p.episode_id, publishedAt: p.published_at }; });
  var others = longer.filter(function (v) { return !taken[v.id] && thAfter_(v.publishedAt, cfg.enabledAt); })
    .map(function (v) { return { video: v.id, episode: '', title: v.title, publishedAt: v.publishedAt }; });
  return episodic.concat(others).sort(function (a, b) { return parseDate_(a.publishedAt) - parseDate_(b.publishedAt); });
}

function thTaken_(c) {
  return thPosts_().some(function (r) { return r.video === c.video || (c.episode && r.episode === c.episode); });
}

function thSendEpisode_(rec, acc) {
  var ep = rec.episode ? dbFindById_('EPISODES', rec.episode) : { title: rec.title };
  if (!ep) return thFail_(rec, 'The episode no longer exists.');
  var allowed = function () {
    var cfg = thConfig_();
    return cfg.enabled && thAfter_(rec.publishedAt, cfg.enabledAt);
  };
  if (!rec.container && !allowed()) {
    rec.state = 'skipped';
    rec.error = 'The video was public before automatic posts were turned on.';
    return thSavePost_(rec);
  }
  var text = rec.container ? '' : thRender_(thConfig_().template, ep.title, rec.url);
  if (thCount_(text) > TH_TEXT_MAX_) return thFail_(rec, thTooLong_(text));
  return thSend_(rec, acc, text, allowed);
}

/**
 * Moves one record as far as possible. Every step is stored before the next one starts.
 * @param {function(): boolean} allowed asked again right before publishing
 * @return {Object} the record: state 'posted', 'failed', 'skipped' or still 'waiting'
 */
function thSend_(rec, acc, text, allowed) {
  if (!rec.container) {
    var form = { media_type: 'TEXT', text: text };
    if (rec.url) form.link_attachment = rec.url;
    var topic = thConfig_().topic;
    if (topic) form.topic_tag = topic;
    var made = thHttp_('v1.0/' + acc.userId + '/threads', { method: 'post', payload: form });
    if (made.code !== 200 || !made.data.id) return thRefused_(rec, made);
    rec.container = String(made.data.id);
    thSavePost_(rec);
    if (!THREADS_HTTP_OVERRIDE_) Utilities.sleep(TH_WAIT_MS_);
  }

  var check = thHttp_('v1.0/' + rec.container + '?fields=status,error_message', {});
  if (check.code !== 200) return thRefused_(rec, check);
  var status = String(check.data.status || '');
  if (status === 'EXPIRED' || status === 'ERROR') {
    if (rec.attempted) return thFail_(rec, 'Threads did not confirm this post. Look at the account first; try again only if the post is not there.');
    // Never published: a new container next time cannot create a second post.
    rec.container = '';
    return thRefused_(rec, { code: 400, data: {}, why: 'Threads could not prepare the post (' + status + ').' });
  }
  if (status !== 'FINISHED' && status !== 'PUBLISHED') return thSavePost_(rec); // still preparing

  if (status === 'FINISHED') {
    var go = withLock_(function () {
      if (!allowed()) return false;
      rec.attempted = true;
      thSavePost_(rec);
      return true;
    });
    if (!go) {
      rec.state = 'skipped';
      rec.error = 'Automatic posts were turned off before this post was published.';
      return thSavePost_(rec);
    }
  }
  var done = thHttp_('v1.0/' + acc.userId + '/threads_publish', { method: 'post', payload: { creation_id: rec.container } });
  if (done.code !== 200 || !done.data.id) return thRefused_(rec, done);
  rec.state = 'posted';
  rec.post = String(done.data.id);
  rec.error = '';
  rec.at = nowIso_();
  thSavePost_(rec);
  // Only for the link in Settings. The post exists, so a problem here changes nothing.
  try {
    var link = String(thHttp_('v1.0/' + rec.post + '?fields=permalink', {}).data.permalink || '');
    if (/^https:\/\/(www\.)?threads\.(com|net)\//.test(link)) { rec.link = link; thSavePost_(rec); }
  } catch (e) { /* the ID is stored */ }
  logActivity_('postToThreads', rec.episode ? 'EPISODE' : 'SYSTEM', rec.episode, 'Threads post ' + rec.post + ' published' + (rec.url ? ' for ' + rec.url : '') + '.', 'SUCCESS');
  return rec;
}

/** Token, limit and server problems stop the run and keep the record waiting. Other refusals count. */
function thRefused_(rec, res) {
  thSavePost_(rec);
  var err = thError_(res);
  if (err) throw err;
  rec.refusals = (rec.refusals || 0) + 1;
  rec.error = res.why || 'Threads refused the post (code ' + res.code + ').';
  return rec.refusals >= TH_MAX_REFUSALS_ ? thFail_(rec, rec.error) : thSavePost_(rec);
}

function thFail_(rec, message) {
  rec.state = 'failed';
  rec.error = message;
  rec.at = nowIso_();
  thSavePost_(rec);
  logActivity_('postToThreads', rec.episode ? 'EPISODE' : 'SYSTEM', rec.episode, 'Threads post failed', 'FAILURE', message);
  return rec;
}

/** Runs fn alone. @return null when another run is working */
function thWithRun_(fn) {
  var id = Utilities.getUuid();
  var mine = withLock_(function () {
    var run = thRead_(PROP_TH_RUN);
    if (run && run.until > Date.now()) return false;
    thWrite_(PROP_TH_RUN, { id: id, until: Date.now() + TH_RUN_MS_ });
    return true;
  });
  if (!mine) return null;
  try {
    return fn();
  } finally {
    var now = thRead_(PROP_TH_RUN);
    if (now && now.id === id) thProps_().deleteProperty(thKey_(PROP_TH_RUN));
  }
}

/* ============================== Text ============================== */

function thTemplateRule_(text) {
  var t = textRule_(text, 1, 1000).replace(/\r\n?/g, '\n');
  if (t.indexOf('{title}') === -1 || t.indexOf('{url}') === -1) throw new ValidationError('The template needs both {title} and {url}.');
  var other = (t.match(/\{[^{}\s]*\}/g) || []).filter(function (x) { return x !== '{title}' && x !== '{url}'; });
  if (other.length) throw new ValidationError('Unknown placeholder ' + other[0] + '. Use {title} and {url}.');
  var shortest = thRender_(t, 'A', thUrl_('AAAAAAAAAAA'));
  if (thCount_(shortest) > TH_TEXT_MAX_) throw new ValidationError(thTooLong_(shortest));
  return t;
}

/** Fills both placeholders in one pass, so braces inside a title stay as typed. 'Kenapa?' + '.' becomes 'Kenapa?' */
/** Threads takes one topic per post. A topic with a community's exact name is how a post can reach it. */
function thTopicRule_(value) {
  if (typeof value !== 'string') throw new ValidationError('The topic must be text.');
  var t = value.trim().replace(/^#\s*/, '');
  if (/[.&\r\n\t]/.test(t)) throw new ValidationError('Threads does not allow a period or & in a topic.');
  if (t.length > TH_TOPIC_MAX_) throw new ValidationError('The topic can have at most ' + TH_TOPIC_MAX_ + ' characters.');
  return t;
}

function thRender_(template, title, url) {
  var name = ytEpisodeTitle_(title);
  return String(template).replace(/\{title\}(\.?)|\{url\}/g, function (m, dot) {
    if (m === '{url}') return url;
    return name + (/[.!?…]$/.test(name) ? '' : dot);
  });
}

/** Threads counts an emoji as its number of UTF-8 bytes and other characters as one. */
function thCount_(text) {
  var n = 0;
  Array.from(String(text)).forEach(function (ch) {
    var code = ch.codePointAt(0);
    if (code > 0xFFFF) n += 4;
    else if (code === 0x200D || code === 0xFE0F || (code > 0xFF && /\p{Extended_Pictographic}/u.test(ch))) n += 3;
    else n += 1;
  });
  return n;
}

function thTooLong_(text) {
  return 'The Threads text has ' + thCount_(text) + ' characters; the limit is ' + TH_TEXT_MAX_ + '. Shorten the template or the title.';
}

function thUrl_(id) { return 'https://www.youtube.com/shorts/' + id; }

function thLatest_() {
  var p = dbFindAll_('PUBLISHING', { platform: 'YOUTUBE', status: 'PUBLISHED' }).filter(function (x) { return ytVideoId_(x) && parseDate_(x.published_at); })
    .sort(function (a, b) { return parseDate_(b.published_at) - parseDate_(a.published_at); })[0];
  var ep = p && dbFindById_('EPISODES', p.episode_id);
  return ep ? { title: ep.title, url: thUrl_(ytVideoId_(p)) } : null;
}

function thPreview_(template) {
  var latest = thLatest_();
  var ep = latest || { title: 'Kenapa Langit Berwarna Biru?', url: thUrl_('AAAAAAAAAAA') };
  var text = thRender_(template, ep.title, ep.url);
  var count = thCount_(text);
  return { text: text, count: count, limit: TH_TEXT_MAX_, ok: count <= TH_TEXT_MAX_, title: ep.title, sample: !latest };
}

/* ============================== Token and account ============================== */

function thToken_() {
  var t = String(thProps_().getProperty(thKey_(PROP_TH_TOKEN)) || '').trim();
  if (!t) throw new ValidationError('No Threads token yet. Add ' + PROP_TH_TOKEN + ' in Script Properties (README, section 8).');
  return t;
}

/** What is known about the current token. A newly typed token starts empty. */
function thAccount_() {
  var hash = textHash_(thToken_());
  var acc = thRead_(PROP_TH_ACCOUNT);
  if (acc && acc.hash === hash) return acc;
  acc = { hash: hash, seenAt: Date.now() };
  thWrite_(PROP_TH_ACCOUNT, acc);
  return acc;
}

/** Asks Threads which account the token is for. */
function thConnect_() {
  var acc = thAccount_();
  var res = thHttp_('v1.0/me?fields=id,username', {});
  if (res.code !== 200 || !res.data.id) {
    var err = thError_(res) || new ValidationError('Threads refused the request (code ' + res.code + ').');
    if (err.thToken) { acc.problem = err.message; thWrite_(PROP_TH_ACCOUNT, acc); }
    throw err;
  }
  acc.userId = String(res.data.id);
  acc.username = String(res.data.username || acc.userId);
  acc.problem = '';
  thWrite_(PROP_TH_ACCOUNT, acc);
  return acc;
}

/**
 * Refreshes the token once a week. A new token must be 24 hours old first, so an unknown
 * end date is looked up after 25 hours. After a failure it tries again the next day.
 */
function thKeepToken_(acc) {
  var now = Date.now();
  var due = acc.expiresAt ? now - acc.refreshedAt >= TH_REFRESH_MS_ : now - acc.seenAt >= 25 * 60 * 60 * 1000;
  if (!due || (acc.triedAt && now - acc.triedAt < TH_DAY_MS_)) return;
  acc.triedAt = now;
  thWrite_(PROP_TH_ACCOUNT, acc);
  var old = thToken_();
  var problem = '', refused = false;
  try {
    var res = thHttp_('refresh_access_token?grant_type=th_refresh_token&access_token=' + encodeURIComponent(old), { noAuth: true });
    if (res.code === 200 && res.data.access_token && Number(res.data.expires_in) > 0) {
      withLock_(function () {
        // The owner may have typed another token in the meantime; that one wins.
        if (thToken_() !== old) return;
        acc.hash = textHash_(String(res.data.access_token));
        acc.refreshedAt = now;
        acc.expiresAt = now + Number(res.data.expires_in) * 1000;
        acc.problem = '';
        thProps_().setProperty(thKey_(PROP_TH_TOKEN), String(res.data.access_token));
        thWrite_(PROP_TH_ACCOUNT, acc);
      });
      return;
    }
    refused = res.code >= 400 && res.code < 500 && res.code !== 429;
    problem = 'Threads did not renew the token (code ' + res.code + ').';
  } catch (e) {
    problem = 'The token could not be renewed: ' + thMessage_(e);
  }
  acc.problem = problem;
  thWrite_(PROP_TH_ACCOUNT, acc);
  logActivity_('refreshThreadsToken', 'SYSTEM', '', 'Threads token not renewed', 'FAILURE', problem);
  var left = thDaysLeft_(acc);
  // One missed attempt with weeks to go is no reason for an email.
  if (refused || (left !== null && left <= TH_WARN_DAYS_)) thWarnToken_(problem);
}

function thDaysLeft_(acc) { return acc && acc.expiresAt ? Math.floor((acc.expiresAt - Date.now()) / TH_DAY_MS_) : null; }

/** Keeps the problem for Settings and emails the owner at most once a day. */
function thWarnToken_(message) {
  try {
    var acc = thAccount_();
    acc.problem = message;
    var to = notificationRecipient_();
    if (to && !(acc.mailedAt && Date.now() - acc.mailedAt < TH_DAY_MS_) && (MAIL_SENDER_OVERRIDE_ || MailApp.getRemainingDailyQuota() > 0)) {
      var left = thDaysLeft_(acc);
      var body = message + (left === null ? '' : left < 0 ? ' The token has expired.' : ' The token ends in ' + left + ' day(s).') +
        ' If this stays, create a new token in your Meta app and replace ' + PROP_TH_TOKEN + ' in Script Properties, then press "Check connection" in Settings.';
      sendMail_(to, '[SciPlora] Threads token needs attention', '<p>' + escHtml_(body) + '</p>', body);
      acc.mailedAt = Date.now();
    }
    thWrite_(PROP_TH_ACCOUNT, acc);
  } catch (e) {
    console.error('Threads warning not sent: ' + thMessage_(e));
  }
}

/* ============================== HTTP ============================== */

/** The only place that contacts Threads. @return {{code: number, data: Object}} */
function thHttp_(path, options) {
  // Test suites use a temporary database: they must never reach Threads.
  if (DB_OVERRIDE_ && !THREADS_HTTP_OVERRIDE_) throw new ValidationError('Network calls are off during tests.');
  var opts = { method: options.method || 'get', muteHttpExceptions: true, headers: {} };
  if (options.payload) opts.payload = options.payload;
  if (!options.noAuth) opts.headers.Authorization = 'Bearer ' + thToken_();
  var res;
  try {
    res = THREADS_HTTP_OVERRIDE_ ? THREADS_HTTP_OVERRIDE_(TH_API_ + path, opts) : UrlFetchApp.fetch(TH_API_ + path, opts);
  } catch (e) {
    // The original message can contain the address with the token, so it is not passed on.
    throw new ValidationError('No connection to Threads. It is tried again later.');
  }
  // IDs have more digits than a JavaScript number can hold, so unquoted ones are read as text.
  var data = {};
  try { data = JSON.parse(String(res.getContentText()).replace(/("id"\s*:\s*)(\d+)/g, '$1"$2"')) || {}; } catch (e) { /* no JSON body */ }
  return { code: res.getResponseCode(), data: data };
}

/** Problems that are not about this one post, or null. Meta's codes: 190 token, 10/200-299 permission, 4/17/32/613 limit. */
function thError_(res) {
  if (res.why) return null;
  var e = (res.data && res.data.error) || {};
  var code = Number(e.code) || 0;
  console.error('Threads: HTTP ' + res.code + ' code ' + code);
  if (res.code === 401 || code === 190) {
    var err = new ValidationError('Threads no longer accepts the token. Create a new one and replace ' + PROP_TH_TOKEN + ' in Script Properties.');
    err.thToken = true;
    return err;
  }
  if (res.code === 429 || [4, 17, 32, 613].indexOf(code) !== -1) return new ValidationError('The Threads limit is reached. It is tried again later.');
  if (res.code === 403 || code === 10 || (code >= 200 && code < 300)) return new ValidationError('Threads refused the permission. The token needs threads_basic and threads_content_publish.');
  // 200 without an ID: the outcome is unknown, so the same container is asked about next time.
  if (res.code >= 500 || res.code === 200) return new ValidationError('Threads did not answer correctly (code ' + res.code + '). It is tried again later.');
  return null;
}

function thMessage_(e) { return (e && e.message) || String(e); }

/* ============================== Trigger ============================== */

function thTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === TH_TRIGGER_HANDLER_; });
}

/** Test suites never create or remove real triggers. */
function thInstallTrigger_() {
  if (DB_OVERRIDE_) return;
  thRemoveTrigger_();
  ScriptApp.newTrigger(TH_TRIGGER_HANDLER_).timeBased().everyMinutes(TH_TRIGGER_MINUTES_).create();
}

function thRemoveTrigger_() {
  if (DB_OVERRIDE_) return;
  thTriggers_().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

function thTriggerInstalled_() { return DB_OVERRIDE_ ? thConfig_().enabled : thTriggers_().length > 0; }

/* ============================== Storage ============================== */

function thProps_() { return PropertiesService.getScriptProperties(); }
function thKey_(name) { return (DB_OVERRIDE_ ? 'TEST_' : '') + name; }

function thRead_(name) {
  try { return JSON.parse(thProps_().getProperty(thKey_(name)) || 'null'); } catch (e) { return null; }
}

function thWrite_(name, value) { thProps_().setProperty(thKey_(name), JSON.stringify(value)); }

function thConfig_() {
  var c = thRead_(PROP_TH_CONFIG) || {};
  return { enabled: c.enabled === true, enabledAt: c.enabledAt || '', userId: c.userId || '', template: c.template || TH_TEMPLATE_, topic: c.topic || '' };
}

function thPost_(videoId) { return thRead_(PROP_TH_POST + videoId); }

function thSavePost_(rec) {
  thWrite_(PROP_TH_POST + rec.video, rec);
  return rec;
}

function thPosts_() {
  var all = thProps_().getProperties();
  var prefix = thKey_(PROP_TH_POST);
  return Object.keys(all).filter(function (k) { return k.indexOf(prefix) === 0; }).map(function (k) {
    // An unreadable record still blocks its video: better no post than a second one.
    try { return JSON.parse(all[k]); } catch (e) { return { video: k.slice(prefix.length), episode: '', state: 'failed', error: 'Unreadable record.', at: '' }; }
  }).sort(function (a, b) { return a.at < b.at ? -1 : (a.at > b.at ? 1 : 0); });
}

/** True when both dates are known and a is later. */
function thAfter_(a, b) {
  var x = parseDate_(a), y = parseDate_(b);
  return !!(x && y && x.getTime() > y.getTime());
}

function thStatus_() {
  var cfg = thConfig_();
  var hasToken = !!thProps_().getProperty(thKey_(PROP_TH_TOKEN));
  var acc = hasToken ? thAccount_() : null;
  var titles = {};
  dbFindAll_('EPISODES').forEach(function (e) { titles[e.episode_id] = '#' + e.episode_number + ' ' + e.title; });
  var posts = thPosts_();
  return {
    enabled: cfg.enabled,
    enabledAt: cfg.enabledAt,
    triggerInstalled: thTriggerInstalled_(),
    hasToken: hasToken,
    username: (acc && acc.username) || '',
    tokenDaysLeft: thDaysLeft_(acc),
    tokenProblem: (acc && acc.problem) || '',
    template: cfg.template,
    topic: cfg.topic,
    defaultTemplate: TH_TEMPLATE_,
    preview: thPreview_(cfg.template),
    lastRun: thRead_(PROP_TH_LAST),
    posts: posts.filter(function (r) { return r.video !== TH_TEST_KEY_; }).reverse().slice(0, 10).map(function (r) {
      return { video_id: r.video, title: titles[r.episode] || r.title || r.video, state: r.state, at: r.at, link: r.link || '', error: r.error || '', unconfirmed: r.state === 'failed' && r.attempted === true };
    }),
    test: posts.filter(function (r) { return r.video === TH_TEST_KEY_; }).map(function (r) { return { state: r.state, at: r.at, link: r.link || '', error: r.error || '' }; })[0] || null
  };
}
