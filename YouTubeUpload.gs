/**
 * YouTubeUpload.gs — upload permission and private uploads to YouTube.
 * -----------------------------------------------------------------------------
 * Public:
 *   getYouTubeUploadStatus()       set up? connected? redirect address
 *   startYouTubeUploadAuth()       Google permission link (valid for 10 minutes)
 *   youTubeUploadCallback(e)       Google returns here after the owner agrees
 *   disconnectYouTubeUpload()      withdraws the permission and forgets it
 *   uploadYouTubeTestVideo(ref)    uploads one Drive video as PRIVATE
 *
 * Why a separate permission: the SciPlora channel belongs to another Google
 * account than this dashboard, and Apps Script's built-in YouTube service only
 * acts as the dashboard account. The owner therefore creates a free OAuth client
 * and picks the SciPlora channel on Google's own page (README, section 8).
 *
 * Secrets: client ID, client secret and refresh token live in Script Properties.
 * They are never returned to the page and never logged.
 *
 * Safety: every upload is PRIVATE. Only the channel connected in Sync YouTube is accepted.
 */

/** Typed by the owner in Project Settings → Script Properties. */
var PROP_YT_CLIENT_ID = 'SCIPLORA_YT_CLIENT_ID';
var PROP_YT_CLIENT_SECRET = 'SCIPLORA_YT_CLIENT_SECRET';
/** Written by this file: {refreshToken, channelId, title, connectedAt}, the pending login, the running upload. */
var PROP_YT_UPLOAD_AUTH = 'SCIPLORA_YT_UPLOAD_AUTH';
var PROP_YT_UPLOAD_NONCE = 'SCIPLORA_YT_UPLOAD_NONCE';
var PROP_YT_UPLOAD_JOB = 'SCIPLORA_YT_UPLOAD_JOB';

var YT_UPLOAD_SCOPES_ = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';
var YT_UPLOAD_MAX_BYTES_ = 50 * 1024 * 1024; // Apps Script sends at most 50 MB per request.
var YT_UPLOAD_LOGIN_SECONDS_ = 600;
var YT_UPLOAD_RUN_MS_ = 7 * 60 * 1000; // A run stops after 6 minutes, so an older job is no longer running.

/** Tests and the local preview replace UrlFetchApp.fetch with a fake. */
var YT_HTTP_OVERRIDE_ = null;

/* ============================== Public API ============================== */

function getYouTubeUploadStatus() {
  return apiCall_('getYouTubeUploadStatus', function () {
    getDatabase_();
    return ytUploadStatus_();
  });
}

/** @return data: { url } Google's permission page. Opening it changes nothing until the owner agrees. */
function startYouTubeUploadAuth() {
  return apiCall_('startYouTubeUploadAuth', function () {
    getDatabase_();
    var client = ytOAuthClient_();
    if (!ytReadProp_(PROP_YT_CHANNEL)) throw new ValidationError('Connect the channel in Analytics → Sync YouTube first.');
    var nonce = Utilities.getUuid();
    PropertiesService.getScriptProperties().setProperty(PROP_YT_UPLOAD_NONCE,
      JSON.stringify({ value: nonce, expires: Date.now() + YT_UPLOAD_LOGIN_SECONDS_ * 1000 }));
    var state = ScriptApp.newStateToken().withMethod('youTubeUploadCallback')
      .withArgument('nonce', nonce).withTimeout(YT_UPLOAD_LOGIN_SECONDS_).createToken();
    return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + ytQuery_({
      client_id: client.id, redirect_uri: ytRedirectUri_(), response_type: 'code', scope: YT_UPLOAD_SCOPES_,
      access_type: 'offline', prompt: 'consent select_account', state: state }) };
  });
}

/** Opened by Google in a new tab. Accepts one answer per permission link. */
function youTubeUploadCallback(e) {
  var res = apiCall_('youTubeUploadCallback', function () {
    getDatabase_();
    var p = (e && e.parameter) || {};
    var pending = ytReadProp_(PROP_YT_UPLOAD_NONCE);
    PropertiesService.getScriptProperties().deleteProperty(PROP_YT_UPLOAD_NONCE);
    if (!pending || !p.nonce || p.nonce !== pending.value || Date.now() > pending.expires) {
      throw new ValidationError('This permission link is no longer valid. Start again from Settings.');
    }
    if (p.error || !p.code) throw new ValidationError('Permission was not given. Nothing was changed.');

    var client = ytOAuthClient_();
    var token = ytToken_({ code: p.code, client_id: client.id, client_secret: client.secret,
      redirect_uri: ytRedirectUri_(), grant_type: 'authorization_code' });
    var wanted = ytReadProp_(PROP_YT_CHANNEL);
    var problem = '';
    var hit = null;
    if (!token.refresh_token) {
      problem = 'Google did not return a lasting permission. Start again from Settings.';
    } else if (String(token.scope || '').indexOf('youtube.upload') === -1) {
      problem = 'The upload permission was not ticked. Start again and tick both YouTube permissions.';
    } else {
      var list = ytChannelList_(ytJson_(ytHttp_('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        { headers: { Authorization: 'Bearer ' + token.access_token } })));
      hit = list.filter(function (c) { return wanted && c.id === wanted.id; })[0];
      if (!hit) {
        problem = 'You chose ' + (list[0] ? '"' + list[0].title + '"' : 'an account without a channel') + ', but the dashboard is connected to "' +
          (wanted ? wanted.title : '—') + '". Start again and choose that channel.';
      }
    }
    if (problem) {
      ytRevoke_(token.refresh_token || token.access_token);
      throw new ValidationError(problem);
    }
    PropertiesService.getScriptProperties().setProperty(PROP_YT_UPLOAD_AUTH,
      JSON.stringify({ refreshToken: token.refresh_token, channelId: hit.id, title: hit.title, connectedAt: nowIso_() }));
    logActivity_('youTubeUploadCallback', 'SYSTEM', hit.id, 'Upload permission given for "' + hit.title + '".', 'SUCCESS');
    return respond_({}, 'Uploads to "' + hit.title + '" are allowed. Close this tab, go back to the dashboard and press "Check again".');
  });
  return HtmlService.createHtmlOutput('<div style="font:16px/1.5 sans-serif;max-width:32em;margin:3em auto;padding:0 1em"><h2>' +
    (res.success ? 'Connected' : 'Not connected') + '</h2><p>' + ytHtml_(res.message) + '</p></div>').setTitle(CONFIG.APP_NAME);
}

function disconnectYouTubeUpload() {
  return apiCall_('disconnectYouTubeUpload', function () {
    getDatabase_();
    var auth = ytReadProp_(PROP_YT_UPLOAD_AUTH);
    var revoked = !auth || ytRevoke_(auth.refreshToken);
    PropertiesService.getScriptProperties().deleteProperty(PROP_YT_UPLOAD_AUTH);
    logActivity_('disconnectYouTubeUpload', 'SYSTEM', '', 'Upload permission removed.', 'SUCCESS');
    return respond_(ytUploadStatus_(), revoked ? 'Upload permission removed.'
      : 'The dashboard forgot the permission, but Google did not confirm it. Also remove it at myaccount.google.com/permissions.');
  });
}

/**
 * Uploads one Drive video as PRIVATE with a fixed test title. It writes no episode or record.
 * @param {string} ref Drive link of the video
 * @return data: { videoId, studioUrl, recovered }
 */
function uploadYouTubeTestVideo(ref) {
  return apiCall_('uploadYouTubeTestVideo', function () {
    getDatabase_();
    var file = ytDriveVideo_(ref);
    var res = ytUploadVideo_(file, {
      title: 'SciPlora: uji upload dashboard',
      description: 'Video uji dari SciPlora Command Center. Boleh dihapus.'
    });
    logActivity_('uploadYouTubeTestVideo', 'SYSTEM', res.videoId, 'Private test video uploaded.', 'SUCCESS');
    return respond_(res, res.recovered ? 'The previous upload had already arrived. No second copy was made.' : 'Uploaded as a private video.');
  });
}

/* ============================== Upload ============================== */

/**
 * Uploads a Drive file. The session address is stored before the bytes are sent: after a
 * lost connection the next call first asks YouTube whether the video arrived, so a
 * retry cannot create a second copy.
 * @param {Object} meta { title, description }
 */
function ytUploadVideo_(file, meta) {
  var props = PropertiesService.getScriptProperties();
  var token = ytAccessToken_();
  var job = withLock_(function () {
    var old = ytReadProp_(PROP_YT_UPLOAD_JOB);
    if (old) {
      if (!old.interrupted && Date.now() - old.startedAt < YT_UPLOAD_RUN_MS_) throw new ValidationError('An upload is already running. Wait for it to finish.');
      var check = ytHttp_(old.session, { method: 'put', followRedirects: false, headers: { Authorization: 'Bearer ' + token, 'Content-Range': 'bytes */' + old.size } });
      var arrived = ytUploadResult_(check);
      // 308 = incomplete, 404/410 = session expired. Anything else leaves the outcome unknown, so nothing new is sent.
      if (!arrived && [308, 404, 410].indexOf(check.code) === -1) throw ytUploadError_(check);
      props.deleteProperty(PROP_YT_UPLOAD_JOB);
      if (arrived) return { done: arrived };
    }
    var start = ytHttp_('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false', {
      method: 'post', contentType: 'application/json; charset=UTF-8',
      headers: { Authorization: 'Bearer ' + token, 'X-Upload-Content-Length': String(file.size), 'X-Upload-Content-Type': file.mimeType },
      payload: JSON.stringify({
        snippet: { title: meta.title, description: meta.description, categoryId: '27', defaultLanguage: 'id' },
        status: { privacyStatus: 'private', selfDeclaredMadeForKids: true }
      })
    });
    var session = start.code === 200 ? start.headers.location : '';
    if (!session) throw ytUploadError_(start);
    var fresh = { session: session, size: file.size, startedAt: Date.now(), interrupted: false };
    props.setProperty(PROP_YT_UPLOAD_JOB, JSON.stringify(fresh));
    return fresh;
  });
  if (job.done) return ytUploaded_(job.done, true);

  var res;
  try {
    res = ytHttp_(job.session, { method: 'put', followRedirects: false, contentType: file.mimeType, headers: { Authorization: 'Bearer ' + token }, payload: file.blob() });
  } catch (e) {
    res = { code: 0 };
  }
  var video = ytUploadResult_(res);
  if (video) {
    props.deleteProperty(PROP_YT_UPLOAD_JOB);
    return ytUploaded_(video, false);
  }
  if (res.code === 0 || res.code === 308 || res.code >= 500) {
    job.interrupted = true;
    props.setProperty(PROP_YT_UPLOAD_JOB, JSON.stringify(job));
    throw new ValidationError('The connection to YouTube broke off. Try again: the dashboard first checks whether the video arrived.');
  }
  props.deleteProperty(PROP_YT_UPLOAD_JOB);
  throw ytUploadError_(res);
}

/** The video resource of a finished upload, or null. */
function ytUploadResult_(res) {
  if (res.code !== 200 && res.code !== 201) return null;
  try {
    var v = JSON.parse(res.body);
    return v && v.id ? v : null;
  } catch (e) { return null; }
}

function ytUploaded_(video, recovered) {
  return { videoId: video.id, studioUrl: 'https://studio.youtube.com/video/' + video.id + '/edit', recovered: recovered };
}

/** @return {{name, size, mimeType, blob: function}} a readable video of at most 50 MB */
function ytDriveVideo_(ref) {
  var id = driveFileIdFromUrl_(String(ref || '').trim());
  if (!id) throw new ValidationError('Paste the Google Drive link of the video.');
  var f;
  try { f = DriveApp.getFileById(id); } catch (e) { throw new ValidationError('The Drive file was not found, or this account cannot open it.'); }
  if (f.isTrashed()) throw new ValidationError('That Drive file is in the trash.');
  var mime = String(f.getMimeType() || '');
  if (mime.indexOf('video/') !== 0) throw new ValidationError('"' + f.getName() + '" is not a video.');
  var size = Number(f.getSize());
  if (!size) throw new ValidationError('"' + f.getName() + '" is empty.');
  if (size > YT_UPLOAD_MAX_BYTES_) throw new ValidationError('"' + f.getName() + '" is larger than 50 MB. Upload it in YouTube Studio.');
  return { name: f.getName(), size: size, mimeType: mime, blob: function () { return f.getBlob(); } };
}

/* ============================== Permission ============================== */

function ytUploadStatus_() {
  var props = PropertiesService.getScriptProperties();
  var auth = ytReadProp_(PROP_YT_UPLOAD_AUTH);
  var channel = ytReadProp_(PROP_YT_CHANNEL);
  return {
    configured: !!(props.getProperty(PROP_YT_CLIENT_ID) && props.getProperty(PROP_YT_CLIENT_SECRET)),
    channel: channel ? { id: channel.id, title: channel.title } : null,
    connected: auth ? { title: auth.title, connectedAt: auth.connectedAt } : null,
    redirectUri: ytRedirectUri_()
  };
}

function ytRedirectUri_() { return 'https://script.google.com/macros/d/' + ScriptApp.getScriptId() + '/usercallback'; }

function ytOAuthClient_() {
  var props = PropertiesService.getScriptProperties();
  var id = String(props.getProperty(PROP_YT_CLIENT_ID) || '').trim();
  var secret = String(props.getProperty(PROP_YT_CLIENT_SECRET) || '').trim();
  if (!id || !secret) throw new ValidationError('The upload connection is not set up yet (README, section 8).');
  return { id: id, secret: secret };
}

/** A fresh access token. It is used once and never stored. */
function ytAccessToken_() {
  var auth = ytReadProp_(PROP_YT_UPLOAD_AUTH);
  if (!auth) throw new ValidationError('Allow uploads to YouTube in Settings first.');
  var channel = ytReadProp_(PROP_YT_CHANNEL);
  if (!channel || channel.id !== auth.channelId) throw new ValidationError('The upload permission is for another channel than the one connected in Sync YouTube. Remove it in Settings and allow uploads again.');
  var client = ytOAuthClient_();
  return ytToken_({ refresh_token: auth.refreshToken, client_id: client.id, client_secret: client.secret, grant_type: 'refresh_token' }).access_token;
}

function ytToken_(form) {
  var res = ytHttp_('https://oauth2.googleapis.com/token', { method: 'post', payload: form });
  var data = {};
  try { data = JSON.parse(res.body) || {}; } catch (e) { /* handled below */ }
  if (res.code === 200 && data.access_token) return data;
  console.error('YouTube permission: HTTP ' + res.code + ' ' + String(data.error || ''));
  if (data.error === 'invalid_grant') throw new ValidationError('The upload permission has expired or was withdrawn. Allow uploads again in Settings.');
  if (data.error === 'invalid_client' || data.error === 'unauthorized_client') throw new ValidationError('Google does not accept the client ID or client secret. Check both in Script Properties.');
  throw new ValidationError('Google did not confirm the upload permission. Try again later.');
}

/** @return {boolean} true when Google confirmed */
function ytRevoke_(token) {
  if (!token) return true;
  try { return ytHttp_('https://oauth2.googleapis.com/revoke', { method: 'post', payload: { token: token } }).code === 200; } catch (e) { return false; }
}

/* ============================== HTTP ============================== */

/** The only place that calls UrlFetchApp. @return {{code, headers, body}} header names in lower case */
function ytHttp_(url, options) {
  var opts = shallowCopy_(options || {});
  opts.muteHttpExceptions = true;
  // Test suites use a temporary database: they must never reach Google.
  if (DB_OVERRIDE_ && !YT_HTTP_OVERRIDE_) throw new ValidationError('Network calls are off during tests.');
  var res;
  try {
    res = YT_HTTP_OVERRIDE_ ? YT_HTTP_OVERRIDE_(url, opts) : UrlFetchApp.fetch(url, opts);
  } catch (e) {
    // The original message can contain the request address, so it is not passed on.
    throw new ValidationError('No connection to Google. Try again in a moment.');
  }
  var headers = {}, raw = res.getHeaders();
  Object.keys(raw).forEach(function (k) { headers[k.toLowerCase()] = raw[k]; });
  return { code: res.getResponseCode(), headers: headers, body: res.getContentText() };
}

function ytJson_(res) {
  if (res.code !== 200) throw ytUploadError_(res);
  return JSON.parse(res.body);
}

/** Logs the HTTP status and Google's short reason only; request data never reaches the log. */
function ytUploadError_(res) {
  var err = {};
  try { err = JSON.parse(res.body).error || {}; } catch (e) { /* no JSON body */ }
  var reason = String((err.errors && err.errors[0] && err.errors[0].reason) || '');
  console.error('YouTube upload: HTTP ' + res.code + ' ' + reason);
  if (reason === 'uploadLimitExceeded') return new ValidationError('YouTube\'s daily upload limit for this channel is reached. Try again tomorrow.');
  if (/quota|rateLimit/i.test(reason)) return new ValidationError('The daily YouTube quota is used up. Try again tomorrow.');
  if (reason === 'accessNotConfigured') return new ValidationError('YouTube Data API v3 is not enabled in your Google Cloud project (README, section 8).');
  if (res.code === 401 || res.code === 403) return new ValidationError('YouTube refused the upload permission. Allow uploads again in Settings.');
  return new ValidationError('YouTube did not accept the request (code ' + res.code + '). Try again later.');
}

function ytQuery_(params) {
  return Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
}

function ytHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
