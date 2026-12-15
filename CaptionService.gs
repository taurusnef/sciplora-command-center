/**
 * CaptionService.gs — rule-based Indonesian caption generator (Phase 2, AUTO-02).
 * -----------------------------------------------------------------------------
 * Public: generateCaptions, updateCaption (getCaptions lives in PublishingService).
 *
 * Captions are built from fixed templates plus stored episode data (title,
 * topic, hook, description, category) and SETTINGS (brand name, mascot, CTA,
 * hashtag templates). No AI service or external API is called, so the same
 * episode always produces the same drafts.
 *
 * Drafts are stored in CAPTIONS (one row per episode + platform). They are
 * drafts: the owner edits them on the dashboard and copies them into a
 * publication record ("Use this draft") before publishing. Existing drafts
 * are never overwritten unless the caller asks for it explicitly.
 *
 * A caption is shown/used as:  title ⏎⏎ description ⏎⏎ cta, plus hashtags.
 */

var CAPTION_EDIT_FIELDS_ = ['title', 'description', 'hashtags', 'cta'];

/* ============================== Public API ============================== */

/**
 * Generates caption drafts for every enabled platform of an episode.
 * @param {string} episodeId
 * @param {{overwrite: boolean=, platforms: string[]=}=} options
 *        overwrite: replace drafts that already exist (default false = keep them)
 *        platforms: limit to these platforms (default: all enabled platforms)
 * @return data: { created: string[], updated: string[], skipped: string[], captions: Object[] }
 */
function generateCaptions(episodeId, options) {
  return apiCall_('generateCaptions', function () {
    var key = requireId_(episodeId, 'episode_id');
    var opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {};
    var overwrite = opts.overwrite === true;
    var platforms = enabledPlatforms_();
    if (opts.platforms !== undefined) {
      if (!Array.isArray(opts.platforms) || !opts.platforms.length) throw new ValidationError('platforms must be a non-empty list.');
      platforms = opts.platforms.map(function (p) { return String(p).trim().toUpperCase(); });
      platforms.forEach(function (p) {
        if (ENUMS.PLATFORM.indexOf(p) === -1) throw new ValidationError('Unknown platform "' + p + '".');
      });
    }

    var res = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      if (ep.status === 'REJECTED') throw new ValidationError('Captions are not generated for rejected episodes.');
      var ctx = captionContext_();
      var existing = {};
      dbFindAll_('CAPTIONS', { episode_id: key }).forEach(function (c) { existing[c.platform] = c; });
      var out = { created: [], updated: [], skipped: [] };
      platforms.forEach(function (p) {
        var draft = buildCaption_(ep, p, ctx);
        if (existing[p]) {
          if (!overwrite) { out.skipped.push(p); return; }
          dbUpdate_('CAPTIONS', existing[p].caption_id, draft);
          out.updated.push(p);
        } else {
          draft.episode_id = key;
          draft.platform = p;
          dbInsert_('CAPTIONS', draft);
          out.created.push(p);
        }
      });
      out.captions = dbFindAll_('CAPTIONS', { episode_id: key });
      out.ep = ep;
      return out;
    });

    var ep = res.ep;
    delete res.ep;
    logActivity_('generateCaptions', 'EPISODE', key, 'Episode #' + ep.episode_number + ': ' + res.created.length +
      ' caption draft(s) created, ' + res.updated.length + ' regenerated, ' + res.skipped.length + ' kept.', 'SUCCESS');
    var msg = [];
    if (res.created.length) msg.push(res.created.length + ' draft(s) created');
    if (res.updated.length) msg.push(res.updated.length + ' regenerated');
    if (res.skipped.length) msg.push(res.skipped.length + ' existing kept');
    return respond_(res, (msg.join(', ') || 'Nothing to do') + '.');
  });
}

/**
 * Edits a caption draft. Only title, description, hashtags and cta can change.
 * Platform limits (CAPTION_LIMITS) are enforced on the result.
 * @param {string} captionId
 * @param {Object} data
 */
function updateCaption(captionId, data) {
  return apiCall_('updateCaption', function () {
    var key = requireId_(captionId, 'caption_id');
    var patch = pickFields_(data, CAPTION_EDIT_FIELDS_);
    if (!Object.keys(patch).length) throw new ValidationError('Nothing to update.');
    var saved = withLock_(function () {
      var before = dbFindById_('CAPTIONS', key);
      if (!before) throw new ValidationError('Caption "' + key + '" not found.');
      var merged = shallowCopy_(before);
      Object.keys(patch).forEach(function (k) {
        if (patch[k] !== null && typeof patch[k] === 'object') throw new ValidationError(k + ' must be text.');
        merged[k] = patch[k] === null || patch[k] === undefined ? '' : String(patch[k]).trim();
      });
      merged.hashtags = hashtagRule_(merged.hashtags);
      validateCaptionLimits_(merged);
      return dbUpdate_('CAPTIONS', key, {
        title: merged.title, description: merged.description, hashtags: merged.hashtags, cta: merged.cta
      });
    });
    logActivity_('updateCaption', 'CAPTION', key, PLATFORM_LABELS[saved.platform] + ' caption draft edited (episode ' + saved.episode_id + ').', 'SUCCESS');
    return respond_(saved, 'Caption saved.');
  });
}

/* ============================== Helpers ============================== */

/** Settings used by the templates, read once per request. */
function captionContext_() {
  var tags = {};
  ENUMS.PLATFORM.forEach(function (p) { tags[p] = String(getSetting_('hashtags_' + p.toLowerCase(), '')); });
  return {
    brand: String(getSetting_('brand_name', 'SciPlora')),
    mascot: String(getSetting_('brand_mascot', 'Phoebe')),
    cta: String(getSetting_('cta_default', '')),
    tagsDefault: String(getSetting_('hashtags_default', '')),
    tags: tags
  };
}

/** Full text as posted: title, description, cta and hashtags. */
function composeCaptionText_(c) {
  return [c.title, c.description, c.cta, c.hashtags].filter(function (x) { return x; }).join('\n\n');
}

/** Throws a ValidationError when a caption breaks its platform's limits. */
function validateCaptionLimits_(c) {
  var lim = CAPTION_LIMITS[c.platform];
  var errors = [];
  if (!String(c.title || '').trim()) errors.push('Title cannot be empty.');
  if (String(c.title || '').length > lim.title) errors.push('Title must be at most ' + lim.title + ' characters for ' + PLATFORM_LABELS[c.platform] + '.');
  var tagCount = c.hashtags ? String(c.hashtags).split(/\s+/).length : 0;
  if (tagCount > lim.hashtags) errors.push('Use at most ' + lim.hashtags + ' hashtags for ' + PLATFORM_LABELS[c.platform] + '.');
  var total = composeCaptionText_(c).length;
  if (total > lim.text) errors.push('The full caption is ' + total + ' characters; ' + PLATFORM_LABELS[c.platform] + ' allows ' + lim.text + '.');
  if (String(c.cta || '').length > 300) errors.push('CTA must be at most 300 characters.');
  if (errors.length) throw new ValidationError(errors.join(' '));
}

/** Collapses whitespace inside a line; keeps paragraph breaks out of single fields. */
function cleanText_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
}

/** Adds a full stop when a sentence has no closing punctuation. */
function sentence_(s) {
  var t = cleanText_(s);
  if (!t) return '';
  return /[.!?…"')]$/.test(t) ? t : t + '.';
}

/** Shortens text to max characters at a word boundary, ending with "…". */
function truncateText_(s, max) {
  var t = String(s || '');
  if (t.length <= max) return t;
  var cut = t.slice(0, Math.max(0, max - 1));
  var space = cut.lastIndexOf(' ');
  if (space > max * 0.6) cut = cut.slice(0, space);
  return cut.replace(/[\s,;:.]+$/, '') + '…';
}

/** "#Fotosintesis" from "fotosintesis"; '' when nothing usable remains. */
function wordTag_(s) {
  var words = cleanText_(s).split(' ').map(function (w) { return w.replace(/[^A-Za-z0-9]/g, ''); })
    .filter(function (w) { return w; });
  if (!words.length) return '';
  var tag = words.map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join('');
  return tag.length >= 2 && tag.length <= 40 ? '#' + tag : '';
}

/** Default hashtags + platform hashtags + topic/category tags, deduplicated and capped. */
function captionHashtags_(ep, platform, ctx) {
  var all = [ctx.tagsDefault, ctx.tags[platform], wordTag_(ep.topic), wordTag_(ep.category)].join(' ');
  var seen = {};
  var list = all.split(/\s+/).filter(function (t) {
    if (!/^#[^\s#]{1,100}$/.test(t)) return false;
    var k = t.toLowerCase();
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  });
  return list.slice(0, CAPTION_LIMITS[platform].hashtags).join(' ');
}

/** Picks a template variant deterministically (same episode → same text). */
function pickVariant_(list, ep, salt) {
  var n = (Math.floor(Number(ep.episode_number)) || 0) + salt;
  return list[((n % list.length) + list.length) % list.length];
}

/** Fills {placeholders} in a template string. */
function fillTemplate_(tpl, values) {
  return tpl.replace(/\{(\w+)\}/g, function (m, k) { return values.hasOwnProperty(k) ? values[k] : m; });
}

/**
 * Builds one caption draft for a platform.
 * @return {{title: string, description: string, hashtags: string, cta: string}}
 */
function buildCaption_(ep, platform, ctx) {
  var title = cleanText_(ep.title);
  var topic = cleanText_(ep.topic);
  var hook = sentence_(ep.hook);
  var desc = sentence_(ep.description);
  var v = { title: title, topic: topic || title, brand: ctx.brand, mascot: ctx.mascot };
  var defaultHook = fillTemplate_(pickVariant_([
    'Si kecil pernah bertanya, "{title}" Yuk, cari tahu jawabannya bersama {mascot}!',
    'Kenapa ya bisa begitu? Ayo bertualang sains bersama {mascot}!',
    '{mascot} punya pertanyaan seru hari ini. Ikut cari tahu, yuk!'
  ], ep, 0), v);
  // Without a topic the title (often a question) is not pasted into a sentence.
  var body = desc || (topic
    ? fillTemplate_('Ayo belajar tentang {topic} dengan cara yang seru dan mudah dipahami bersama {mascot}.', v)
    : fillTemplate_('Yuk, temukan jawabannya bersama {mascot} dengan cara yang seru dan mudah dipahami!', v));
  var hashtags = captionHashtags_(ep, platform, ctx);
  var c;

  if (platform === 'YOUTUBE') {
    var ytTitle = title + ' | Sains Seru bersama ' + ctx.mascot;
    c = {
      title: ytTitle.length <= CAPTION_LIMITS.YOUTUBE.title ? ytTitle : truncateText_(title, CAPTION_LIMITS.YOUTUBE.title),
      description: [hook || defaultHook, body,
        topic ? fillTemplate_('Di video ini si kecil belajar tentang {topic}.', v) : '',
        'Cocok untuk anak usia 3–5 tahun. Tonton bersama ya, Ayah dan Bunda!'].filter(Boolean).join('\n\n'),
      cta: [ctx.cta, 'Subscribe supaya tidak ketinggalan video berikutnya!'].filter(Boolean).join(' ')
    };
  } else if (platform === 'INSTAGRAM') {
    c = {
      title: hook || fillTemplate_(pickVariant_(['Si kecil pernah bertanya, "{title}"', 'Yuk cari tahu: {title}', 'Pertanyaan seru hari ini: {title}'], ep, 1), v),
      description: [body,
        topic ? fillTemplate_('Tips untuk Ayah & Bunda: setelah menonton, ajak si kecil ngobrol tentang {topic}, lalu cari contohnya di sekitar rumah.', v)
          : 'Tips untuk Ayah & Bunda: setelah menonton, ajak si kecil menceritakan kembali apa yang ia pelajari dengan kata-katanya sendiri.'].join('\n\n'),
      cta: ['Simpan video ini dan bagikan ke sesama orang tua.', ctx.cta].filter(Boolean).join(' ')
    };
  } else if (platform === 'TIKTOK') {
    var short = truncateText_(body, 160);
    c = {
      title: hook ? truncateText_(hook, 120) : fillTemplate_(pickVariant_(['{title} Tebak dulu, yuk!', 'Ada yang tahu jawabannya? {title}', 'Pertanyaan si kecil hari ini: {title}'], ep, 2), v),
      description: ['Tonton sampai habis ya!', short].join(' '),
      cta: 'Follow ' + ctx.brand + ' untuk sains seru bersama ' + ctx.mascot + '!'
    };
  } else {
    c = {
      title: title,
      description: [hook || defaultHook, body,
        'Video singkat ini cocok ditonton bersama si kecil (usia 3–5 tahun) dan bisa jadi bahan obrolan seru di rumah.'].join('\n\n'),
      cta: ['Bagikan ke keluarga dan teman yang punya si kecil yang suka bertanya!', ctx.cta].filter(Boolean).join(' ')
    };
  }
  c.title = truncateText_(c.title, CAPTION_LIMITS[platform].title);
  c.cta = truncateText_(c.cta, 300);
  c.hashtags = hashtags;
  // Keep the full caption inside the platform limit by shortening the description.
  var over = composeCaptionText_(c).length - CAPTION_LIMITS[platform].text;
  if (over > 0) c.description = truncateText_(c.description, Math.max(50, c.description.length - over - 1));
  return c;
}
