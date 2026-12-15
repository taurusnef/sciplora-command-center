/**
 * PublishStudio.gs — one video and one cover to YouTube, TikTok and Facebook.
 * -----------------------------------------------------------------------------
 * Public:
 *   getPublishingPlan(episodeId)                      texts, times and state per platform
 *   savePublishingPlan(episodeId, items)              saves texts and times
 *   startYouTubeVideo(episodeId, file)                opens (or resumes) the upload
 *   sendYouTubeVideoPart(uploadId, offset, base64)    passes one part on to YouTube
 *   sendYouTubeVideoFromDrive(episodeId, driveLink)   same upload, read from Drive
 *   getYouTubeVideoState(episodeId)                   asks YouTube about the uploaded video
 *   setYouTubeCover(episodeId, base64)                sets the cover (JPEG or PNG)
 *   releaseYouTubeVideo(episodeId)                    after deleting the video in YouTube Studio
 *
 * YouTube is automatic: the video is uploaded as PRIVATE with a publish time and
 * YouTube makes it public at that time. TikTok and Facebook have no free official
 * way for this, so the dashboard prepares the text and the owner schedules the
 * video in the platform's own tool. Instagram is left out on the owner's request.
 *
 * Why the file goes through this script in parts: the browser reads the file from
 * the owner's computer, and Apps Script accepts at most 50 MB per request. Nothing
 * is stored in Drive. Texts live in CAPTIONS, times and results in PUBLISHING.
 */

var PUBLISH_PLAN_PLATFORMS_ = ['YOUTUBE', 'TIKTOK', 'FACEBOOK'];
var PROP_YT_FILE_JOB = 'SCIPLORA_YT_FILE_JOB'; // the upload in progress
var YT_PART_BYTES_ = 4 * 1024 * 1024;          // YouTube wants a multiple of 256 KB.
var YT_PART_UNIT_ = 256 * 1024;
var YT_FILE_MAX_BYTES_ = 500 * 1024 * 1024;
var YT_COVER_MAX_BYTES_ = 8 * 1024 * 1024;
var YT_JOB_BUSY_MS_ = 2 * 60 * 1000;           // without a sign of life for this long, another upload may start
var YT_MIN_LEAD_MS_ = 15 * 60 * 1000;          // a publish time that passes during the upload would publish at once

/* ============================== Public API ============================== */

function getPublishingPlan(episodeId) {
  return apiCall_('getPublishingPlan', function () { return publishingPlan_(requireId_(episodeId, 'episode_id')); });
}

/**
 * Saves title, description, hashtags and time per platform. Platforms that are
 * already published, or already sent to YouTube, are left unchanged.
 * @param {Object[]} items [{ platform, title, description, hashtags, scheduled_at }]
 */
function savePublishingPlan(episodeId, items) {
  return apiCall_('savePublishingPlan', function () {
    var key = requireId_(episodeId, 'episode_id');
    if (!Array.isArray(items) || !items.length) throw new ValidationError('Nothing to save.');
    var seen = {};
    var clean = items.map(function (raw) {
      var it = pickFields_(raw, ['platform', 'title', 'description', 'hashtags', 'scheduled_at']);
      var platform = String(it.platform || '').toUpperCase();
      if (PUBLISH_PLAN_PLATFORMS_.indexOf(platform) === -1) throw new ValidationError('Unknown platform "' + it.platform + '".');
      if (seen[platform]) throw new ValidationError(PLATFORM_LABELS[platform] + ' appears twice.');
      seen[platform] = true;
      ['title', 'description', 'hashtags', 'scheduled_at'].forEach(function (f) {
        if (it[f] !== null && typeof it[f] === 'object') throw new ValidationError(f + ' must be text.');
        it[f] = isEmpty_(it[f]) ? '' : String(it[f]).trim();
      });
      it.platform = platform;
      it.cta = '';
      it.hashtags = hashtagRule_(it.hashtags);
      validateCaptionLimits_(it);
      if (platform === 'YOUTUBE' && /[<>]/.test(it.title + it.description)) throw new ValidationError('YouTube does not allow < or > in the title and description.');
      return it;
    });

    var saved = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      if (ep.status === 'REJECTED') throw new ValidationError('Episode #' + ep.episode_number + ' is REJECTED; it cannot be scheduled.');
      var pubs = byPlatform_('PUBLISHING', key), caps = byPlatform_('CAPTIONS', key);
      var work = clean.filter(function (it) { return !planLocked_(pubs[it.platform]); });
      // Check every platform before the first write, so a mistake saves nothing.
      work.forEach(function (it) {
        var old = pubs[it.platform];
        var same = old && it.scheduled_at && old.scheduled_at && sameInstant_(old.scheduled_at, it.scheduled_at);
        if (it.scheduled_at && !same) it.scheduled_at = requireFutureIso_(it.scheduled_at, PLATFORM_LABELS[it.platform]);
      });
      work.forEach(function (it) {
        var cap = { title: it.title, description: it.description, hashtags: it.hashtags, cta: '' };
        if (caps[it.platform]) dbUpdate_('CAPTIONS', caps[it.platform].caption_id, cap);
        else { cap.episode_id = key; cap.platform = it.platform; dbInsert_('CAPTIONS', cap); }

        var before = pubs[it.platform];
        var rec = before ? shallowCopy_(before) : { episode_id: key, platform: it.platform, status: 'DRAFT' };
        rec.caption = [it.title, it.description].filter(Boolean).join('\n\n');
        rec.hashtags = it.hashtags;
        rec.scheduled_at = it.scheduled_at;
        if (!rec.video_url && pubs.YOUTUBE && pubs.YOUTUBE.platform_post_id) rec.video_url = pubs.YOUTUBE.video_url;
        if (rec.status === 'CANCELLED' || rec.status === 'DRAFT') rec.status = it.scheduled_at ? 'READY' : 'DRAFT';
        rec = normalizeRecord_('PUBLISHING', rec);
        applyPublicationRules_(rec, before || null);
        syncScheduleForPublication_(before ? dbUpdate_('PUBLISHING', before.publication_id, rec) : dbInsert_('PUBLISHING', rec));
      });
      return work.length;
    });
    logActivity_('savePublishingPlan', 'EPISODE', key, 'Texts and times saved for ' + saved + ' platform(s).', 'SUCCESS');
    return respond_(publishingPlan_(key), 'Saved.');
  });
}

/**
 * Opens an upload for the episode's YouTube record, or resumes the one that broke off.
 * Title, description and time come from the saved plan, never from this call.
 * @param {Object} file { name, size, mimeType }
 * @return data: { uploadId, next, partBytes, done, videoId, warning }
 */
function startYouTubeVideo(episodeId, file) {
  return apiCall_('startYouTubeVideo', function () {
    return ytPublicJob_(ytOpenJob_(requireId_(episodeId, 'episode_id'), file));
  });
}

/** @param {number} offset position of this part in the file */
function sendYouTubeVideoPart(uploadId, offset, base64) {
  return apiCall_('sendYouTubeVideoPart', function () {
    var job = ytActiveJob_(uploadId);
    // A part that arrived although its answer was lost: go on from where YouTube is.
    if (Number(offset) !== job.sent) return ytPublicJob_(job);
    return ytPublicJob_(ytSendPart_(job, ytDecode_(base64)));
  });
}

/** Fallback when the file is only in Drive. At most 50 MB. */
function sendYouTubeVideoFromDrive(episodeId, driveLink) {
  return apiCall_('sendYouTubeVideoFromDrive', function () {
    var key = requireId_(episodeId, 'episode_id');
    var file = ytDriveVideo_(driveLink);
    var job = ytOpenJob_(key, file);
    return ytPublicJob_(job.done ? job : ytSendPart_(job, file.blob().getBytes().slice(job.sent)));
  });
}

/**
 * Reads the uploaded video's state from YouTube. A video that YouTube refused is
 * recorded as FAILED with the reason.
 * @return data: { exists, processing: 'processing'|'succeeded'|'failed', privacy, publishAt }
 */
function getYouTubeVideoState(episodeId) {
  return apiCall_('getYouTubeVideoState', function () {
    var pub = ytUploadedRecord_(requireId_(episodeId, 'episode_id'));
    return ytVideoState_(pub, ytAccessToken_());
  });
}

/** Sets the cover of the uploaded video. YouTube accepts it once the video is processed. */
function setYouTubeCover(episodeId, base64) {
  return apiCall_('setYouTubeCover', function () {
    var pub = ytUploadedRecord_(requireId_(episodeId, 'episode_id'));
    var bytes = ytDecode_(base64);
    if (bytes.length > YT_COVER_MAX_BYTES_) throw new ValidationError('The cover is larger than 8 MB.');
    var mime = imageMime_(bytes);
    if (!mime) throw new ValidationError('The cover must be a JPG or PNG image.');
    var token = ytAccessToken_();
    var state = ytVideoState_(pub, token);
    if (!state.exists) throw new ValidationError('The video is no longer on YouTube.');
    if (state.processing !== 'succeeded') throw new ValidationError('YouTube is still processing the video. Send the cover a little later.');
    var res = ytHttp_('https://www.googleapis.com/upload/youtube/v3/thumbnails/set?uploadType=media&videoId=' + encodeURIComponent(pub.platform_post_id), {
      method: 'post', contentType: mime, headers: { Authorization: 'Bearer ' + token }, payload: bytes
    });
    if (res.code === 403) {
      console.error('YouTube cover: HTTP 403');
      throw new ValidationError('YouTube refused the cover. Own covers need a channel with a verified phone number: check youtube.com/verify. The video itself stays scheduled.');
    }
    var sizes = (ytJson_(res).items || [])[0] || {};
    var best = sizes.maxres || sizes.standard || sizes.high || sizes.medium || sizes['default'] || {};
    var url = best.url || 'https://i.ytimg.com/vi/' + pub.platform_post_id + '/hqdefault.jpg';
    withLock_(function () { dbUpdate_('PUBLISHING', pub.publication_id, { cover_url: url }); });
    logActivity_('setYouTubeCover', 'PUBLICATION', pub.publication_id, 'Cover set on YouTube.', 'SUCCESS');
    return respond_({ coverUrl: url }, 'Cover set on YouTube.');
  });
}

/** Frees the record for another file. Refused while the video still exists on YouTube. */
function releaseYouTubeVideo(episodeId) {
  return apiCall_('releaseYouTubeVideo', function () {
    var key = requireId_(episodeId, 'episode_id');
    var pub = ytUploadedRecord_(key);
    if (pub.status === 'PUBLISHED') throw new ValidationError('This episode is already published on YouTube.');
    if (ytVideoState_(pub, ytAccessToken_()).exists) throw new ValidationError('The video is still on YouTube. Delete it in YouTube Studio first.');
    withLock_(function () {
      syncScheduleForPublication_(dbUpdate_('PUBLISHING', pub.publication_id, { platform_post_id: '', video_url: '', cover_url: '', post_url: '', last_error: '', status: 'READY' }));
    });
    logActivity_('releaseYouTubeVideo', 'PUBLICATION', pub.publication_id, 'Video ' + pub.platform_post_id + ' is no longer on YouTube; another file can be sent.', 'SUCCESS');
    return respond_(publishingPlan_(key), 'You can send another video now.');
  });
}

/* ============================== Plan ============================== */

function publishingPlan_(key) {
  var ep = dbFindById_('EPISODES', key);
  if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
  var pubs = byPlatform_('PUBLISHING', key), caps = byPlatform_('CAPTIONS', key);
  var slot = pickPublishingDay_(key, addDaysKey_(toDateKey_(new Date()), 1), dbFindAll_('PUBLISHING')).date + 'T' + publishingTime_() + ':00' + CONFIG.TZ_OFFSET;
  var ctx = captionContext_();
  var enabled = enabledPlatforms_();
  var upload = ytUploadStatus_();
  return {
    episode_id: key, episode_number: ep.episode_number, title: ep.title,
    upload: { ready: !!upload.connected, channel: upload.connected ? upload.connected.title : '' },
    items: PUBLISH_PLAN_PLATFORMS_.filter(function (p) { return enabled.indexOf(p) !== -1; }).map(function (p) {
      var pub = pubs[p], cap = caps[p] || buildCaption_(ep, p, ctx);
      var sent = p === 'YOUTUBE' && pub && pub.platform_post_id;
      return {
        platform: p, label: PLATFORM_LABELS[p], limits: CAPTION_LIMITS[p], tool: PLATFORM_NATIVE_TOOLS_[p],
        title: cap.title, description: [cap.description, cap.cta].filter(Boolean).join('\n\n'), hashtags: cap.hashtags,
        scheduled_at: (pub && pub.scheduled_at) || slot,
        publication_id: pub ? pub.publication_id : '', status: pub ? pub.status : '', last_error: pub ? pub.last_error : '',
        locked: planLocked_(pub), post_url: pub ? pub.post_url : '',
        studioUrl: sent ? ytStudioUrl_(pub.platform_post_id) : '', hasCover: !!(pub && pub.cover_url)
      };
    })
  };
}

/** A note when a change here does not reach the video that waits on YouTube ('' = no note). */
function ytUnchangedNote_(pub) {
  return pub && pub.platform === 'YOUTUBE' && pub.platform_post_id && pub.status !== 'PUBLISHED'
    ? 'The video that is already on YouTube does not change: change or delete it in YouTube Studio too.' : '';
}

/** Published, or already on YouTube: changing it here would not change it there. */
function planLocked_(pub) {
  return !!pub && (pub.status === 'PUBLISHED' || (pub.platform === 'YOUTUBE' && !!pub.platform_post_id && pub.status !== 'FAILED'));
}

function byPlatform_(table, episodeId) {
  var out = {};
  dbFindAll_(table, { episode_id: episodeId }).forEach(function (r) { out[r.platform] = r; });
  return out;
}

/* ============================== Upload job ============================== */

/**
 * The job is stored before the first byte is sent. Opening it again asks YouTube how
 * far the old one got, so a retry continues and never creates a second copy.
 */
function ytOpenJob_(episodeId, file) {
  var size = Number(file && file.size), mime = String((file && file.mimeType) || '');
  if (mime.indexOf('video/') !== 0) throw new ValidationError('Choose a video file.');
  if (!size || size < 1 || Math.floor(size) !== size) throw new ValidationError('The video file is empty.');
  if (size > YT_FILE_MAX_BYTES_) throw new ValidationError('The video is larger than 500 MB. Upload it in YouTube Studio.');
  var token = ytAccessToken_();

  return withLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var old = ytReadProp_(PROP_YT_FILE_JOB);
    if (old) {
      if (old.episodeId !== episodeId && Date.now() - old.at < YT_JOB_BUSY_MS_) throw new ValidationError('Another episode is being uploaded. Wait for it to finish.');
      var check = ytHttp_(old.session, { method: 'put', followRedirects: false, headers: { Authorization: 'Bearer ' + token, 'Content-Range': 'bytes */' + old.size } });
      var arrived = ytUploadResult_(check);
      if (arrived) {
        var finished = ytFinishJob_(old, arrived);
        if (old.episodeId === episodeId) return finished;
      } else if (check.code >= 500 || [401, 403, 408, 429].indexOf(check.code) !== -1) {
        throw ytUploadError_(check); // outcome unknown: send nothing new
      }
    }

    var ep = dbFindById_('EPISODES', episodeId);
    if (!ep) throw new ValidationError('Episode "' + episodeId + '" not found.');
    var pub = byPlatform_('PUBLISHING', episodeId).YOUTUBE, cap = byPlatform_('CAPTIONS', episodeId).YOUTUBE;
    if (!pub || !cap || !pub.scheduled_at) throw new ValidationError('Save the YouTube title and time first.');
    if (pub.status === 'PUBLISHED') throw new ValidationError('This episode is already published on YouTube.');
    if (parseDate_(pub.scheduled_at).getTime() < Date.now() + YT_MIN_LEAD_MS_) throw new ValidationError('Choose a YouTube time at least 15 minutes from now.');
    if (pub.platform_post_id && ytVideoState_(pub, token).exists) throw new ValidationError('This video is already on YouTube. To send another file, delete the old one in YouTube Studio first.');

    var payload = JSON.stringify({
      snippet: { title: cap.title, description: [cap.description, cap.cta, cap.hashtags].filter(Boolean).join('\n\n'), categoryId: '27', defaultLanguage: 'id' },
      status: { privacyStatus: 'private', publishAt: toIso_(parseDate_(pub.scheduled_at)), selfDeclaredMadeForKids: true }
    });
    var job;
    if (old && !arrived && check.code === 308 && old.size === size && old.name === String(file.name) && old.text === textHash_(payload)) {
      job = old;
      job.sent = ytReceived_(check);
    } else {
      var start = ytHttp_('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        method: 'post', contentType: 'application/json; charset=UTF-8',
        headers: { Authorization: 'Bearer ' + token, 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': mime }, payload: payload
      });
      if (start.code !== 200 || !start.headers.location) throw ytUploadError_(start);
      job = { session: start.headers.location, episodeId: episodeId, name: String(file.name), size: size, mimeType: mime, text: textHash_(payload), sent: 0 };
    }
    job.id = Utilities.getUuid(); // an older browser tab can no longer send
    job.at = Date.now();
    props.setProperty(PROP_YT_FILE_JOB, JSON.stringify(job));
    return job;
  });
}

function ytActiveJob_(uploadId) {
  var job = ytReadProp_(PROP_YT_FILE_JOB);
  if (!job || job.id !== String(uploadId)) throw new ValidationError('This upload is no longer active. Press send again.');
  return job;
}

/** Sends bytes from job.sent on. @return the job with its new position, or the finished result */
function ytSendPart_(job, bytes) {
  var end = job.sent + bytes.length;
  if (!bytes.length || end > job.size || (end < job.size && bytes.length % YT_PART_UNIT_)) throw new ValidationError('The video part has a wrong size. Choose the file again.');
  var res = ytHttp_(job.session, {
    method: 'put', followRedirects: false, contentType: job.mimeType, payload: bytes,
    headers: { Authorization: 'Bearer ' + ytAccessToken_(), 'Content-Range': 'bytes ' + job.sent + '-' + (end - 1) + '/' + job.size }
  });
  return withLock_(function () {
    ytActiveJob_(job.id);
    var video = ytUploadResult_(res);
    if (video) return ytFinishJob_(job, video);
    // The job stays stored: the next start asks YouTube what arrived.
    if (res.code !== 308) throw res.code >= 500 ? new ValidationError('The connection to YouTube broke off. Press send again to continue.') : ytUploadError_(res);
    job.sent = ytReceived_(res);
    job.at = Date.now();
    PropertiesService.getScriptProperties().setProperty(PROP_YT_FILE_JOB, JSON.stringify(job));
    return job;
  });
}

/** Number of bytes YouTube has, from "Range: bytes=0-4194303" (no header = nothing). */
function ytReceived_(res) {
  var m = String(res.headers.range || '').match(/-(\d+)$/);
  return m ? Number(m[1]) + 1 : 0;
}

/** Writes the result to the YouTube record. Must run inside withLock_. */
function ytFinishJob_(job, video) {
  var warning = '';
  var pubs = byPlatform_('PUBLISHING', job.episodeId), pub = pubs.YOUTUBE;
  if (!pub) {
    warning = 'The video is on YouTube, but its record was deleted. Check it in YouTube Studio.';
  } else {
    var at = parseDate_((video.status && video.status.publishAt) || '');
    var rec = shallowCopy_(pub);
    rec.platform_post_id = video.id;
    rec.post_url = '';
    rec.video_url = ytStudioUrl_(video.id);
    rec.cover_url = '';
    rec.last_error = '';
    rec.status = at ? 'SCHEDULED' : 'READY';
    if (at) rec.scheduled_at = toIso_(at);
    else warning = rec.last_error = 'YouTube kept the video private without a publish time. Set the time in YouTube Studio.';
    rec = normalizeRecord_('PUBLISHING', rec);
    applyPublicationRules_(rec, pub);
    syncScheduleForPublication_(dbUpdate_('PUBLISHING', pub.publication_id, rec));
    // Same video: the reminder then knows that TikTok and Facebook have a video too.
    ['TIKTOK', 'FACEBOOK'].forEach(function (p) {
      if (pubs[p] && !pubs[p].video_url) dbUpdate_('PUBLISHING', pubs[p].publication_id, { video_url: rec.video_url });
    });
  }
  PropertiesService.getScriptProperties().deleteProperty(PROP_YT_FILE_JOB);
  logActivity_('sendYouTubeVideo', 'PUBLICATION', pub ? pub.publication_id : '', 'Video ' + video.id + ' sent to YouTube.' + (warning ? ' ' + warning : ''), warning ? 'INFO' : 'SUCCESS');
  return { done: true, videoId: video.id, warning: warning, id: job.id, sent: job.size };
}

/** What the page may see. The upload address stays on the server. */
function ytPublicJob_(job) {
  return { uploadId: job.id, next: job.sent, partBytes: YT_PART_BYTES_, done: !!job.done, videoId: job.videoId || '',
    studioUrl: job.videoId ? ytStudioUrl_(job.videoId) : '', warning: job.warning || '' };
}

/* ============================== Uploaded video ============================== */

function ytUploadedRecord_(episodeId) {
  var pub = byPlatform_('PUBLISHING', episodeId).YOUTUBE;
  if (!pub || !pub.platform_post_id) throw new ValidationError('This episode has no video on YouTube yet.');
  return pub;
}

function ytVideoState_(pub, token) {
  var res = ytHttp_('https://www.googleapis.com/youtube/v3/videos?' + ytQuery_({ part: 'status,processingDetails', id: pub.platform_post_id }), { headers: { Authorization: 'Bearer ' + token } });
  var v = (ytJson_(res).items || [])[0];
  if (!v) return { exists: false, processing: '', privacy: '', publishAt: '' };
  var st = v.status || {}, run = (v.processingDetails || {}).processingStatus;
  var refused = st.uploadStatus === 'rejected' || st.uploadStatus === 'failed';
  if (refused && pub.status !== 'FAILED' && pub.status !== 'PUBLISHED') {
    var why = 'YouTube refused the video (' + (st.rejectionReason || st.failureReason || st.uploadStatus) + ').';
    var rec = shallowCopy_(pub);
    rec.status = 'FAILED';
    rec.last_error = why;
    syncScheduleForPublication_(dbUpdate_('PUBLISHING', pub.publication_id, rec));
    logActivity_('getYouTubeVideoState', 'PUBLICATION', pub.publication_id, 'YouTube refused the video.', 'FAILURE', why);
  }
  return { exists: true, privacy: st.privacyStatus || '', publishAt: st.publishAt || '',
    processing: refused || run === 'failed' || run === 'terminated' ? 'failed' : (run === 'succeeded' || st.uploadStatus === 'processed' ? 'succeeded' : 'processing') };
}

/**
 * Marks uploaded videos as PUBLISHED once the public can see them. Called by the
 * YouTube refresh, so it uses the read-only service and needs no upload permission.
 * @return {number} records changed
 */
function ytMarkPublic_() {
  var waiting = {};
  dbFindAll_('PUBLISHING', { platform: 'YOUTUBE' }).forEach(function (p) {
    if (['SCHEDULED', 'READY'].indexOf(p.status) !== -1 && YT_VIDEO_ID_RE_.test(p.platform_post_id)) waiting[p.platform_post_id] = p.publication_id;
  });
  var ids = Object.keys(waiting), changed = 0;
  for (var i = 0; i < ids.length; i += YT_BATCH_) {
    (ytCall_(function () { return ytClient_().videos(ids.slice(i, i + YT_BATCH_)); }).items || []).forEach(function (v) {
      if (!v.status || v.status.privacyStatus !== 'public') return;
      withLock_(function () {
        var before = dbFindById_('PUBLISHING', waiting[v.id]);
        if (!before || before.status === 'PUBLISHED' || before.platform_post_id !== v.id) return;
        var rec = shallowCopy_(before);
        rec.status = 'PUBLISHED';
        rec.post_url = 'https://www.youtube.com/shorts/' + v.id;
        rec.published_at = v.snippet && v.snippet.publishedAt;
        rec = normalizeRecord_('PUBLISHING', rec);
        applyPublicationRules_(rec, before);
        syncScheduleForPublication_(dbUpdate_('PUBLISHING', before.publication_id, rec));
        changed++;
      });
    });
  }
  return changed;
}

/* ============================== Small helpers ============================== */

function ytStudioUrl_(id) { return 'https://studio.youtube.com/video/' + encodeURIComponent(id) + '/edit'; }

function ytDecode_(base64) {
  if (typeof base64 !== 'string' || !base64) throw new ValidationError('The file could not be read. Choose it again.');
  try { return Utilities.base64Decode(base64); } catch (e) { throw new ValidationError('The file could not be read. Choose it again.'); }
}

/** Checks the content, not the file name. Apps Script bytes are signed. */
function imageMime_(bytes) {
  var b = [0, 1, 2, 3].map(function (i) { return bytes[i] & 255; });
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
  return '';
}

/** Short fingerprint, only to notice that the text changed since the upload was opened. */
function textHash_(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h + ':' + s.length;
}
