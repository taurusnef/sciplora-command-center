/**
 * YouTubeSync.gs — Phase 5: read-only YouTube metrics.
 * -----------------------------------------------------------------------------
 * Public:
 *   getYouTubeStatus()             service available? channel connected? last sync
 *   findYouTubeChannels(handle)    channels of this Google account, or one public channel by @handle
 *   connectYouTube(id, options)    remember one of those channels (turns sync on)
 *   disconnectYouTube()            forget it (turns sync off)
 *   syncYouTubeAnalytics(options)  check (dryRun, default) or save snapshots
 *   refreshYouTube(options)        add the channel's Shorts as episodes, then save today's numbers
 *
 * Read-only by design: the manifest asks for youtube.readonly and
 * yt-analytics.readonly only, so this code cannot upload, edit or delete
 * anything on the channel. There is no token to store: Apps Script's advanced
 * services use the script owner's own authorization.
 *
 * Every number goes through buildSnapshot_ + dbInsert_ like a manual snapshot.
 * A number YouTube does not report stays empty; it is never written as 0.
 *
 * Views, likes and comments come from the Data API (current totals). Shares,
 * subscribers gained, watch time and retention come from the Analytics API,
 * which runs a few days behind.
 *
 * Public statistics mode: a channel that belongs to another Google account can be
 * connected by @handle. Only views, likes and comments are public, so the
 * Analytics API is not called and the other numbers stay empty.
 */

/** Script Properties: the connected channel {id, title, connectedAt, publicOnly} and the last saved sync {at, saved}. */
var PROP_YT_CHANNEL = 'SCIPLORA_YT_CHANNEL';
var PROP_YT_LAST_SYNC = 'SCIPLORA_YT_LAST_SYNC';

var YT_VIDEO_ID_RE_ = /^[A-Za-z0-9_-]{11}$/;
var YT_BATCH_ = 50; // videos.list accepts at most 50 IDs per call.
var YT_IMPORT_CHUNK_ = 10; // New episodes per browser request, so the page can show progress.
var YT_SHORT_MAX_SECONDS_ = 180; // YouTube has no "is a Short" field; Shorts are at most 3 minutes.

/** Tests and the local preview replace the Google services with a fake client. */
var YT_CLIENT_OVERRIDE_ = null;

/* ============================== Public API ============================== */

function getYouTubeStatus() {
  return apiCall_('getYouTubeStatus', function () {
    getDatabase_();
    return ytStatus_();
  });
}

/**
 * Lists the channels the script owner's authorization can read. Saves nothing.
 * @param {string=} handle '@name', a channel ID or a channel link: look up that public channel instead
 */
function findYouTubeChannels(handle) {
  return apiCall_('findYouTubeChannels', function () {
    getDatabase_();
    if (!isEmpty_(handle)) {
      var found = ytPublicChannels_(ytChannelFilter_(handle));
      if (!found.length) throw new ValidationError('YouTube has no channel with that handle. Check the spelling.');
      return { channels: found, publicOnly: true };
    }
    var list = ytOwnChannels_();
    if (!list.length) throw new ValidationError('This Google account has no YouTube channel. Use the @handle of the SciPlora channel instead.');
    return { channels: list, publicOnly: false };
  });
}

/**
 * @param {string} channelId one of findYouTubeChannels()
 * @param {Object=} options { publicOnly: true } = another account's channel, public numbers only
 */
function connectYouTube(channelId, options) {
  return apiCall_('connectYouTube', function () {
    getDatabase_();
    var id = requireId_(channelId, 'channel_id');
    var publicOnly = !!(options && options.publicOnly === true);
    var hit = (publicOnly ? ytPublicChannels_({ id: id }) : ytOwnChannels_()).filter(function (c) { return c.id === id; })[0];
    if (!hit) throw new ValidationError(publicOnly ? 'YouTube did not return that channel.' : 'That channel does not belong to this Google account.');
    PropertiesService.getScriptProperties().setProperty(PROP_YT_CHANNEL,
      JSON.stringify({ id: hit.id, title: hit.title, connectedAt: nowIso_(), publicOnly: publicOnly }));
    logActivity_('connectYouTube', 'SYSTEM', hit.id, 'YouTube channel connected (read-only' + (publicOnly ? ', public statistics' : '') + ').', 'SUCCESS');
    return respond_(ytStatus_(), 'Connected to "' + hit.title + '".');
  });
}

/** Forgets the channel. Saved snapshots stay. */
function disconnectYouTube() {
  return apiCall_('disconnectYouTube', function () {
    getDatabase_();
    PropertiesService.getScriptProperties().deleteProperty(PROP_YT_CHANNEL);
    logActivity_('disconnectYouTube', 'SYSTEM', '', 'YouTube channel disconnected. Saved snapshots were kept.', 'SUCCESS');
    return respond_(ytStatus_(), 'YouTube disconnected. Saved snapshots were kept.');
  });
}

/**
 * Reads the numbers of every published YouTube record and saves one snapshot per episode.
 * An episode that already has a YouTube snapshot today (synced, typed or imported) is skipped.
 * @param {Object=} options { dryRun: true (default) = check only, false = save }
 * @return data: { dryRun, channel, total, ready, saved, skipped, errors, warnings: [],
 *   rows: [{episode_number, title, status: 'ok'|'skipped'|'error', message, snapshot}] }
 */
function syncYouTubeAnalytics(options) {
  return apiCall_('syncYouTubeAnalytics', function () {
    var dryRun = !(options && options.dryRun === false);
    getDatabase_();
    var channel = ytReadProp_(PROP_YT_CHANNEL);
    if (!channel) throw new ValidationError('Connect your YouTube channel first.');
    var out = ytSnapshots_(channel, dryRun);
    if (!out.total) throw new ValidationError('No published YouTube records yet. Mark a YouTube publication as published, with its link, first.');
    if (!dryRun) {
      logActivity_('syncYouTubeAnalytics', 'ANALYTICS', '', 'YouTube sync: ' + out.saved + ' snapshot(s) saved, ' +
        out.skipped + ' skipped, ' + out.errors + ' with problems.', out.errors ? 'INFO' : 'SUCCESS');
    }
    return respond_(out, (dryRun ? out.ready + ' snapshot(s) ready to save' : out.saved + ' snapshot(s) saved') +
      (out.skipped ? ', ' + out.skipped + ' already recorded today' : '') +
      (out.errors ? ', ' + out.errors + ' with problems' : '') + '.');
  });
}

/**
 * Keeps the dashboard in step with the connected channel. Runs when the dashboard
 * opens and in the daily job. Does nothing when no channel is connected.
 *   1. Every public Short that is not recorded yet becomes a PUBLISHED episode with a
 *      PUBLISHED YouTube record. An episode with the same title is linked instead.
 *   2. Once all Shorts are recorded, today's numbers are saved (one snapshot per episode per day).
 * While episodes are still waiting for their YouTube upload, a Short whose title matches
 * none of them is "held": it may be one of those episodes, so the owner decides.
 * @param {Object=} options { add: [videoId] } = add these held Shorts as new episodes
 * @return data: { connected, added, linked, remaining, saved, held: [{video_id, title, url}] }
 */
function refreshYouTube(options) {
  return apiCall_('refreshYouTube', function () {
    getDatabase_();
    var add = options && Array.isArray(options.add) ? options.add.map(String) : [];
    if (add.some(function (id) { return !YT_VIDEO_ID_RE_.test(id); })) throw new ValidationError('Invalid video ID.');
    var res = ytRefresh_(YT_IMPORT_CHUNK_, add);
    var parts = [];
    if (res.added) parts.push(res.added + ' Short(s) added as episodes');
    if (res.linked) parts.push(res.linked + ' Short(s) linked to existing episodes');
    if (res.saved) parts.push(res.saved + ' YouTube snapshot(s) saved');
    return respond_(res, parts.length ? parts.join(', ') + '.' : (res.connected ? 'YouTube is up to date.' : 'No YouTube channel is connected.'));
  });
}

/* ============================== Channel import ============================== */

/**
 * @param {number} limit most new Shorts to record in this run
 * @param {boolean=} detectOnly true = record Shorts but save no numbers (the 15-minute Threads run);
 *   res.longer then lists the public videos over 3 minutes, which are never recorded as episodes
 */
function ytRefresh_(limit, add, detectOnly) {
  var res = { connected: false, added: 0, linked: 0, remaining: 0, saved: 0, published: 0, held: [] };
  var channel = ytReadProp_(PROP_YT_CHANNEL);
  // Test suites use a temporary database: never fill it from the real channel.
  if (!channel || (DB_OVERRIDE_ && !YT_CLIENT_OVERRIDE_)) return res;
  res.connected = true;

  // Videos this dashboard uploaded earlier: YouTube has made them public by now.
  res.published = ytMarkPublic_();
  var known = ytKnownVideoIds_();
  var longer = [];
  var fresh = ytNewShorts_(channel.id, known, longer);
  if (detectOnly) res.longer = longer;
  var done = 0;
  fresh.forEach(function (v) {
    if (done >= limit) { res.remaining++; return; }
    // One lock per video, so a long import never blocks other writes for long.
    var what = withLock_(function () { return ytRecordShort_(v, (add || []).indexOf(v.id) !== -1); });
    if (what === 'held') res.held.push({ video_id: v.id, title: v.title, url: v.url });
    else if (what) { res[what]++; done++; }
  });
  if (!res.remaining && !detectOnly) res.saved = ytSnapshots_(channel, false).saved;
  if (res.added || res.linked || res.saved || res.published) {
    logActivity_('refreshYouTube', 'SYSTEM', channel.id, 'YouTube: ' + (res.published ? res.published + ' scheduled video(s) went public, ' : '') + res.added + ' Short(s) added, ' + res.linked + ' linked, ' +
      res.saved + ' snapshot(s) saved.', 'SUCCESS');
  }
  return res;
}

/** Any status counts: a link on a cancelled record keeps that video from coming back. */
function ytKnownVideoIds_() {
  var known = {};
  dbFindAll_('PUBLISHING', { platform: 'YOUTUBE' }).forEach(function (p) { var id = ytVideoId_(p); if (id) known[id] = true; });
  return known;
}

/** Public Shorts of the channel that are not in `known`, oldest first. */
function ytNewShorts_(channelId, known, longer) {
  var client = ytClient_();
  var ids = [], token = '';
  do {
    // The uploads playlist of channel UCxxx is UUxxx.
    var page = ytCall_(function () { return client.uploads(String(channelId).replace(/^UC/, 'UU'), token); });
    (page.items || []).forEach(function (i) {
      var id = i.contentDetails && i.contentDetails.videoId;
      if (id && !known[id] && ids.indexOf(id) === -1) ids.push(id);
    });
    token = page.nextPageToken || '';
  } while (token);

  var out = [];
  for (var i = 0; i < ids.length; i += YT_BATCH_) {
    (ytCall_(function () { return client.videos(ids.slice(i, i + YT_BATCH_)); }).items || []).forEach(function (v) {
      var sn = v.snippet || {};
      var seconds = ytSeconds_(v.contentDetails && v.contentDetails.duration);
      if (sn.channelId !== channelId || !v.status || v.status.privacyStatus !== 'public') return;
      if (!seconds || !sn.publishedAt) return;
      if (seconds > YT_SHORT_MAX_SECONDS_) {
        if (longer) longer.push({ id: v.id, title: ytEpisodeTitle_(sn.title), publishedAt: sn.publishedAt });
        return;
      }
      out.push({ id: v.id, title: ytEpisodeTitle_(sn.title), description: String(sn.description || '').slice(0, EPISODE_LIMITS_.description),
        publishedAt: sn.publishedAt, url: 'https://www.youtube.com/shorts/' + v.id });
    });
  }
  return out.sort(function (a, b) { return a.publishedAt < b.publishedAt ? -1 : (a.publishedAt > b.publishedAt ? 1 : 0); });
}

/**
 * Records one Short. Callers hold the lock.
 * @return {string} 'added' | 'linked' | 'held' | '' (already recorded by another tab)
 */
function ytRecordShort_(video, forceNew) {
  if (ytKnownVideoIds_()[video.id]) return '';
  var pubs = {};
  dbFindAll_('PUBLISHING', { platform: 'YOUTUBE' }).forEach(function (p) { pubs[p.episode_id] = p; });
  var key = ytTitleKey_(video.title);
  var waiting = false, same = [];
  dbFindAll_('EPISODES').forEach(function (e) {
    var p = pubs[e.episode_id];
    if (e.status === 'REJECTED' || (p && ['PUBLISHED', 'CANCELLED'].indexOf(p.status) !== -1)) return;
    if (p) waiting = true;
    if (key && ytTitleKey_(e.title) === key) same.push(e);
  });
  if (!forceNew && (same.length > 1 || (!same.length && waiting))) return 'held';

  var link = !forceNew && same.length === 1;
  var episodeId;
  if (link) {
    episodeId = same[0].episode_id;
  } else {
    var input = { episode_number: nextEpisodeNumber_(), title: video.title, description: video.description, status: 'PUBLISHED' };
    validateEpisodeRules_(input);
    episodeId = dbInsert_('EPISODES', input).episode_id;
  }
  var before = link ? pubs[episodeId] : null;
  var rec = before ? shallowCopy_(before) : { episode_id: episodeId, platform: 'YOUTUBE' };
  rec.status = 'PUBLISHED';
  rec.post_url = video.url;
  rec.platform_post_id = video.id;
  rec.published_at = video.publishedAt;
  rec = normalizeRecord_('PUBLISHING', rec);
  applyPublicationRules_(rec, before);
  syncScheduleForPublication_(before ? dbUpdate_('PUBLISHING', before.publication_id, rec) : dbInsert_('PUBLISHING', rec));
  return link ? 'linked' : 'added';
}

/** 'Kenapa Langit Biru? | SciPlora #shorts' -> 'Kenapa Langit Biru?' */
function ytEpisodeTitle_(title) {
  var full = String(title || '').trim();
  var s = full.split(/\s+\|\s+/)[0].replace(/(\s+#[^\s#]+)+$/, '').trim();
  return (s || full || 'YouTube Short').slice(0, EPISODE_LIMITS_.title);
}

/** Titles match when their letters and digits match; emoji, case and punctuation are ignored. */
function ytTitleKey_(title) {
  return String(title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** ISO 8601 duration ('PT1M5S') in seconds; 0 when unknown. */
function ytSeconds_(iso) {
  var m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ''));
  return m ? (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0) : 0;
}

/* ============================== Sync steps ============================== */

/** Reads the numbers of every published YouTube record; saves them unless dryRun. */
function ytSnapshots_(channel, dryRun) {
  var episodesById = {};
  dbFindAll_('EPISODES').forEach(function (e) { episodesById[e.episode_id] = e; });
  var rows = ytCandidates_(episodesById);
  ytSkipRecordedToday_(rows);

  // Google is called before the lock is taken, so a slow reply never blocks other writes.
  var warnings = [];
  var open = rows.filter(function (r) { return r.status === 'ok'; });
  if (open.length) ytFillNumbers_(open, channel.id, episodesById, warnings, channel.publicOnly === true);

  var saved = 0;
  if (!dryRun && rows.some(function (r) { return r.status === 'ok'; })) {
    withLock_(function () {
      ytSkipRecordedToday_(rows); // another tab may have saved in the meantime
      rows.forEach(function (r) {
        if (r.status !== 'ok') return;
        dbInsert_('ANALYTICS', r.snapshot);
        saved++;
      });
    });
    if (saved) {
      PropertiesService.getScriptProperties().setProperty(PROP_YT_LAST_SYNC, JSON.stringify({ at: nowIso_(), saved: saved }));
    }
  }
  var count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
  return { dryRun: dryRun, channel: channel, total: rows.length, ready: count('ok'), saved: saved,
    skipped: count('skipped'), errors: count('error'), warnings: warnings, rows: rows };
}

/** One row per PUBLISHED YouTube record. Rows without a usable video ID are errors. */
function ytCandidates_(episodesById) {
  var uses = {};
  var rows = dbFindAll_('PUBLISHING', { platform: 'YOUTUBE', status: 'PUBLISHED' }).map(function (p) {
    var ep = episodesById[p.episode_id] || {};
    var videoId = ytVideoId_(p);
    if (videoId) uses[videoId] = (uses[videoId] || 0) + 1;
    return { episode_id: p.episode_id, episode_number: ep.episode_number === undefined ? '' : ep.episode_number,
      title: ep.title || '', video_id: videoId, status: 'ok', message: '', snapshot: null };
  });
  rows.forEach(function (r) {
    if (!episodesById[r.episode_id]) ytFailRow_(r, 'The episode of this record no longer exists.');
    else if (!r.video_id) ytFailRow_(r, 'No YouTube video ID in the post link. Check the link of this record.');
    // Saving it for both episodes would count the same views twice.
    else if (uses[r.video_id] > 1) ytFailRow_(r, 'Another episode uses the same video link. Correct one of them.');
  });
  return rows.sort(function (a, b) { return Number(a.episode_number) - Number(b.episode_number); });
}

/** The ID in the post link wins; a typed platform_post_id is the fallback. */
function ytVideoId_(publication) {
  var fromUrl = parsePostUrl_('YOUTUBE', publication.post_url).id;
  var id = fromUrl || String(publication.platform_post_id || '').trim();
  return YT_VIDEO_ID_RE_.test(id) ? id : '';
}

function ytSkipRecordedToday_(rows) {
  var today = toDateKey_(new Date());
  var done = {};
  dbFindAll_('ANALYTICS', { platform: 'YOUTUBE' }).forEach(function (a) {
    if (String(a.recorded_at).slice(0, 10) === today) done[a.episode_id] = true;
  });
  rows.forEach(function (r) {
    if (r.status !== 'ok' || !done[r.episode_id]) return;
    r.status = 'skipped';
    r.message = 'Already has a YouTube snapshot today.';
    r.snapshot = null;
  });
}

/** Reads the APIs (public mode: the Data API only) and builds a validated snapshot per row. Saves nothing. */
function ytFillNumbers_(rows, channelId, episodesById, warnings, publicOnly) {
  var client = ytClient_();
  var videos = {}, reports = {};
  for (var i = 0; i < rows.length; i += YT_BATCH_) {
    var ids = rows.slice(i, i + YT_BATCH_).map(function (r) { return r.video_id; });
    (ytCall_(function () { return client.videos(ids); }).items || []).forEach(function (v) { videos[v.id] = v; });
  }
  var own = rows.map(function (r) { return videos[r.video_id]; })
    .filter(function (v) { return v && v.snippet && v.snippet.channelId === channelId; });
  try {
    for (var k = 0; !publicOnly && k < own.length; k += YT_BATCH_) {
      ytReadReport_(client, channelId, own.slice(k, k + YT_BATCH_), reports);
    }
  } catch (e) {
    // Views, likes and comments are still correct without the report; say what is missing.
    reports = {};
    warnings.push('Shares, subscribers, watch time and retention are missing this time. ' + ytErrorMessage_(e));
  }

  var now = Date.now();
  var existing = dbFindAll_('ANALYTICS', { platform: 'YOUTUBE' });
  rows.forEach(function (r) {
    var v = videos[r.video_id];
    if (!v) return ytFailRow_(r, 'YouTube did not return this video. It may be deleted, or the link may be wrong.');
    if (!v.snippet || v.snippet.channelId !== channelId) return ytFailRow_(r, 'This video is not on the connected channel.');
    var s = v.statistics || {}, a = reports[r.video_id] || {};
    var notes = [];
    var retention = a.averageViewPercentage;
    if (ytHas_(retention) && Number(retention) > 100) {
      // Our column is 0-100; storing 100 instead would be an invented number.
      notes.push('Retention above 100% was left empty.');
      retention = '';
    }
    try {
      r.snapshot = buildSnapshot_({
        episode_id: r.episode_id, platform: 'YOUTUBE',
        views: ytNum_(s.viewCount), likes: ytNum_(s.likeCount), comments: ytNum_(s.commentCount),
        shares: ytNum_(a.shares), followers: ytNum_(a.subscribersGained),
        watch_time: ytHas_(a.estimatedMinutesWatched) ? Math.round(Number(a.estimatedMinutesWatched) / 60 * 100) / 100 : '',
        retention: ytHas_(retention) ? Math.round(Number(retention) * 100) / 100 : ''
      }, episodesById, { now: now });
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      return ytFailRow_(r, e.message);
    }
    // Shares are never public, so public mode does not repeat that on every row.
    var missing = ['views', 'likes', 'comments'].concat(publicOnly ? [] : ['shares']).filter(function (f) { return r.snapshot[f] === ''; });
    if (missing.length) notes.push('Not reported by YouTube: ' + missing.join(', ') + '.');
    r.message = notes.concat(snapshotWarnings_(r.snapshot, existing.filter(function (x) { return x.episode_id === r.episode_id; }))).join(' ');
  });
}

/** Lifetime totals per video, read by column name so the column order does not matter. */
function ytReadReport_(client, channelId, videos, out) {
  var first = videos.map(function (v) { return String(v.snippet.publishedAt || '').slice(0, 10); })
    .filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).sort()[0];
  var res = client.report({
    ids: 'channel==' + channelId,
    // YouTube days are Pacific Time, so start one day before the first publish date.
    startDate: first ? addDaysKey_(first, -1) : '2005-02-14',
    endDate: toDateKey_(new Date()),
    metrics: 'views,shares,estimatedMinutesWatched,averageViewPercentage,subscribersGained',
    dimensions: 'video',
    filters: 'video==' + videos.map(function (v) { return v.id; }).join(','),
    sort: '-views',
    maxResults: YT_BATCH_
  });
  var names = (res.columnHeaders || []).map(function (h) { return h.name; });
  (res.rows || []).forEach(function (row) {
    var rec = {};
    names.forEach(function (n, i) { rec[n] = row[i]; });
    if (rec.video) out[rec.video] = rec;
  });
}

/* ============================== Helpers ============================== */

function ytFailRow_(row, message) {
  row.status = 'error';
  row.message = message;
  row.snapshot = null;
}

function ytHas_(v) { return v !== undefined && v !== null && v !== ''; }

/** The Data API sends counters as strings. A missing counter stays missing. */
function ytNum_(v) { return ytHas_(v) ? Number(v) : ''; }

function ytStatus_() {
  return {
    available: ytAvailable_(),
    channel: ytReadProp_(PROP_YT_CHANNEL),
    lastSync: ytReadProp_(PROP_YT_LAST_SYNC),
    publishedCount: dbFindAll_('PUBLISHING', { platform: 'YOUTUBE', status: 'PUBLISHED' }).length
  };
}

function ytReadProp_(key) {
  var raw = PropertiesService.getScriptProperties().getProperty(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function ytOwnChannels_() {
  var client = ytClient_();
  return ytChannelList_(ytCall_(function () { return client.channels(); }));
}

/** @param {Object} filter { forHandle } or { id } */
function ytPublicChannels_(filter) {
  var client = ytClient_();
  return ytChannelList_(ytCall_(function () { return client.publicChannel(filter); }));
}

function ytChannelList_(res) {
  return (res.items || []).map(function (c) {
    return { id: c.id, title: (c.snippet && c.snippet.title) || c.id, handle: (c.snippet && c.snippet.customUrl) || '' };
  });
}

/** '@SciPlora', 'SciPlora', 'youtube.com/@SciPlora', 'UC...' or 'youtube.com/channel/UC...' as a channels.list filter. */
function ytChannelFilter_(input) {
  var s = String(input).trim();
  var link = /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/(?:channel\/)?([^\/?#]+)/i.exec(s);
  if (link) s = link[1];
  if (/^UC[A-Za-z0-9_-]{22}$/.test(s)) return { id: s };
  s = s.replace(/^@/, '');
  if (!/^[A-Za-z0-9._-]{3,30}$/.test(s)) throw new ValidationError('Enter the channel handle, for example @SciPlora.');
  return { forHandle: '@' + s };
}

function ytAvailable_() {
  return !!YT_CLIENT_OVERRIDE_ || (typeof YouTube !== 'undefined' && typeof YouTubeAnalytics !== 'undefined');
}

/** The only place that touches the Google services. Read calls only, no writes. */
function ytClient_() {
  if (YT_CLIENT_OVERRIDE_) return YT_CLIENT_OVERRIDE_;
  if (!ytAvailable_()) {
    throw new ValidationError('The YouTube services are not enabled in this Apps Script project. Update appsscript.json (README, section 9).');
  }
  return {
    channels: function () { return YouTube.Channels.list('id,snippet', { mine: true, maxResults: 50 }); },
    publicChannel: function (filter) { return YouTube.Channels.list('id,snippet', filter); },
    uploads: function (playlistId, pageToken) {
      var params = { playlistId: playlistId, maxResults: 50 };
      if (pageToken) params.pageToken = pageToken;
      return YouTube.PlaylistItems.list('contentDetails', params);
    },
    videos: function (ids) { return YouTube.Videos.list('id,snippet,statistics,contentDetails,status', { id: ids.join(',') }); },
    report: function (params) { return YouTubeAnalytics.Reports.query(params); }
  };
}

/** Runs a Google call and turns its error into a message the owner can act on. */
function ytCall_(fn) {
  try {
    return fn() || {};
  } catch (e) {
    console.error('YouTube API: ' + (e && e.message));
    throw new ValidationError(ytErrorMessage_(e));
  }
}

function ytErrorMessage_(e) {
  var m = String((e && e.message) || e);
  if (/quota/i.test(m)) return 'The daily YouTube quota is used up. Try again tomorrow.';
  if (/has not been used|is disabled|accessNotConfigured/i.test(m)) return 'The YouTube API is not enabled for this project (README, section 9).';
  if (/insufficient|permission|authoriz|credential|forbidden|login required/i.test(m)) return 'Google refused access. Reload the dashboard and allow the two read-only YouTube permissions.';
  return 'YouTube did not answer correctly. Try again later.';
}
