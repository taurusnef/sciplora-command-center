/**
 * AnalyticsInput.gs — Phase 4: analytics entry, CSV import, trends.
 * -----------------------------------------------------------------------------
 * Public:
 *   saveAnalytics(data)                       one manual snapshot
 *   importAnalyticsCsv(csvText, options)      check (dryRun) or import a CSV
 *   getEpisodeAnalytics(episodeId)            snapshot history of one episode
 *   getAnalyticsTrends(options)               gains per week or month
 *
 * ANALYTICS rows are append-only snapshots of CUMULATIVE counters (views so
 * far, likes so far ...) for one episode on one platform at recorded_at.
 * Gains over a period are differences between snapshots. Nothing is
 * estimated: when a difference cannot be computed honestly the pair is left
 * out and counted as "incomplete".
 */

var ANALYTICS_INPUT_FIELDS_ = ['views', 'likes', 'comments', 'shares', 'followers', 'watch_time', 'retention'];
var ANALYTICS_COUNT_FIELDS_ = ['views', 'likes', 'comments', 'shares', 'followers'];
var CSV_MAX_ROWS_ = 2000;
var CSV_MAX_CHARS_ = 1000000;
var FUTURE_GRACE_MS_ = 5 * 60000;

/** CSV header aliases (lower case, spaces/underscores ignored) → field. */
var CSV_HEADER_ALIASES_ = {
  episode_number: ['episodenumber', 'episode', 'ep', 'episodeno', 'no', 'nomorepisode'],
  episode_id: ['episodeid'],
  platform: ['platform', 'channel'],
  recorded_at: ['recordedat', 'date', 'tanggal', 'datetime', 'snapshotdate'],
  views: ['views', 'view', 'tayangan', 'plays'],
  likes: ['likes', 'like', 'suka'],
  comments: ['comments', 'comment', 'komentar'],
  shares: ['shares', 'share', 'bagikan'],
  followers: ['followers', 'followersgained', 'subscribers', 'subscribersgained', 'pengikut'],
  watch_time: ['watchtime', 'watchtimehours', 'watchhours', 'jamtayang'],
  retention: ['retention', 'avgretention', 'averagepercentageviewed', 'retensi']
};

var PLATFORM_ALIASES_ = {
  YOUTUBE: ['youtube', 'youtubeshorts', 'yt', 'shorts'],
  INSTAGRAM: ['instagram', 'instagramreels', 'ig', 'reels'],
  TIKTOK: ['tiktok', 'tt'],
  FACEBOOK: ['facebook', 'facebookreels', 'fb']
};

/* ============================== Public API ============================== */

/**
 * Saves one snapshot.
 * @param {Object} data { episode_id, platform, recorded_at (default now), views, likes,
 *   comments, shares, followers, watch_time (hours), retention (0-100 %) }
 * Counters are cumulative totals as shown by the platform at recorded_at.
 */
function saveAnalytics(data) {
  return apiCall_('saveAnalytics', function () {
    var d = data || {};
    var snap = withLock_(function () {
      var episodesById = {};
      dbFindAll_('EPISODES').forEach(function (e) { episodesById[e.episode_id] = e; });
      var rec = buildSnapshot_(d, episodesById, { now: Date.now() });
      var warnings = snapshotWarnings_(rec, dbFindAll_('ANALYTICS', { episode_id: rec.episode_id, platform: rec.platform }));
      var saved = dbInsert_('ANALYTICS', rec);
      return { saved: saved, warnings: warnings, ep: episodesById[rec.episode_id] };
    });
    logActivity_('saveAnalytics', 'ANALYTICS', snap.saved.analytics_id, PLATFORM_LABELS[snap.saved.platform] + ' snapshot for episode #' +
      snap.ep.episode_number + ' at ' + snap.saved.recorded_at + '.', 'SUCCESS');
    var out = shallowCopy_(snap.saved);
    out.warnings = snap.warnings;
    return respond_(out, 'Snapshot saved.' + (snap.warnings.length ? ' ' + snap.warnings.join(' ') : ''));
  });
}

/**
 * Checks or imports a CSV of snapshots.
 * Columns (header row, any order; aliases accepted): episode_number or episode_id,
 * platform, recorded_at (yyyy-MM-dd[ HH:mm] or dd/MM/yyyy), views, likes, comments,
 * shares, followers, watch_time, retention. Comma or semicolon separated.
 * @param {string} csvText
 * @param {Object=} options { dryRun: true (default) = check only, false = import }
 * @return data: { dryRun, total, valid, imported, duplicates, errors, rows: [{line, status, message, ...}] }
 */
function importAnalyticsCsv(csvText, options) {
  return apiCall_('importAnalyticsCsv', function () {
    var dryRun = !(options && options.dryRun === false);
    var text = String(csvText === null || csvText === undefined ? '' : csvText);
    if (!text.trim()) throw new ValidationError('The CSV is empty.');
    if (text.length > CSV_MAX_CHARS_) throw new ValidationError('The CSV is too large (max ' + CSV_MAX_CHARS_ + ' characters). Split it into smaller files.');
    var table = parseCsv_(text);
    if (table.length < 2) throw new ValidationError('The CSV needs a header row and at least one data row.');
    if (table.length - 1 > CSV_MAX_ROWS_) throw new ValidationError('Too many rows (max ' + CSV_MAX_ROWS_ + ').');
    var map = mapCsvHeader_(table[0]);

    var result = withLock_(function () {
      var episodesById = {}, episodesByNumber = {};
      dbFindAll_('EPISODES').forEach(function (e) { episodesById[e.episode_id] = e; episodesByNumber[String(e.episode_number)] = e; });
      var existing = {};
      dbFindAll_('ANALYTICS').forEach(function (a) { existing[a.episode_id + '|' + a.platform + '|' + a.recorded_at] = true; });
      var now = Date.now();
      var rows = [], toInsert = [];
      for (var i = 1; i < table.length; i++) {
        var cells = table[i];
        if (cells.every(function (c) { return !String(c).trim(); })) continue;
        var line = i + 1;
        var raw = {};
        Object.keys(map).forEach(function (f) { raw[f] = cells[map[f]] === undefined ? '' : String(cells[map[f]]).trim(); });
        var row = { line: line, status: 'ok', message: '' };
        try {
          var input = csvRowToInput_(raw, episodesByNumber);
          var rec = buildSnapshot_(input, episodesById, { now: now, dateOnlyNoon: true });
          var key = rec.episode_id + '|' + rec.platform + '|' + rec.recorded_at;
          row.episode_number = episodesById[rec.episode_id].episode_number;
          row.platform = rec.platform;
          row.recorded_at = rec.recorded_at;
          row.views = rec.views;
          if (existing[key]) {
            row.status = 'duplicate';
            row.message = 'Already recorded (same episode, platform and time); skipped.';
          } else {
            existing[key] = true;
            toInsert.push(rec);
          }
        } catch (e) {
          if (!(e instanceof ValidationError)) throw e;
          row.status = 'error';
          row.message = e.message;
        }
        rows.push(row);
      }
      if (!rows.length) throw new ValidationError('The CSV has no data rows.');
      var imported = 0;
      if (!dryRun) {
        toInsert.forEach(function (rec) { dbInsert_('ANALYTICS', rec); imported++; });
      }
      return {
        dryRun: dryRun, total: rows.length, valid: toInsert.length, imported: imported,
        duplicates: rows.filter(function (r) { return r.status === 'duplicate'; }).length,
        errors: rows.filter(function (r) { return r.status === 'error'; }).length,
        columns: Object.keys(map), rows: rows
      };
    });
    if (!dryRun) {
      logActivity_('importAnalyticsCsv', 'ANALYTICS', '', 'CSV import: ' + result.imported + ' snapshot(s) added, ' + result.duplicates +
        ' duplicate(s) skipped, ' + result.errors + ' row(s) with errors.', result.errors ? 'INFO' : 'SUCCESS');
    }
    var msg = dryRun
      ? result.valid + ' of ' + result.total + ' row(s) ready to import' + (result.duplicates ? ', ' + result.duplicates + ' duplicate(s)' : '') + (result.errors ? ', ' + result.errors + ' with errors' : '') + '.'
      : result.imported + ' snapshot(s) imported' + (result.duplicates ? ', ' + result.duplicates + ' duplicate(s) skipped' : '') + (result.errors ? ', ' + result.errors + ' row(s) not imported' : '') + '.';
    return respond_(result, msg);
  });
}

/**
 * Snapshot history of one episode, grouped by platform (oldest first),
 * with the latest snapshot of each platform.
 */
function getEpisodeAnalytics(episodeId) {
  return apiCall_('getEpisodeAnalytics', function () {
    var key = requireId_(episodeId, 'episode_id');
    var ep = dbFindById_('EPISODES', key);
    if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
    var rows = dbFindAll_('ANALYTICS', { episode_id: key });
    rows.sort(function (a, b) { return a.recorded_at < b.recorded_at ? -1 : (a.recorded_at > b.recorded_at ? 1 : 0); });
    var platforms = {};
    ENUMS.PLATFORM.forEach(function (p) { platforms[p] = { label: PLATFORM_LABELS[p], snapshots: [], latest: null }; });
    rows.forEach(function (r) {
      if (!platforms[r.platform]) return;
      if (r.engagement_rate === '' || r.engagement_rate === null || r.engagement_rate === undefined) {
        // Rows typed into the sheet by hand may lack the rate: compute it for display only (nothing is written).
        var m = emptyMetrics_();
        addMetrics_(m, r);
        var er = engagementRate_(m);
        r = shallowCopy_(r);
        r.engagement_rate = er === null ? '' : er;
      }
      platforms[r.platform].snapshots.push(r);
      platforms[r.platform].latest = r;
    });
    var totals = emptyMetrics_();
    ENUMS.PLATFORM.forEach(function (p) { if (platforms[p].latest) addMetrics_(totals, platforms[p].latest); });
    return { episode_id: key, episode_number: ep.episode_number, title: ep.title, snapshotCount: rows.length,
      platforms: platforms, totals: totals, engagementRate: engagementRate_(totals) };
  });
}

/**
 * Gains per period (difference of cumulative snapshots).
 * @param {Object=} options { granularity: 'week' (default) | 'month', periods: 1-26 (default 8) }
 */
function getAnalyticsTrends(options) {
  return apiCall_('getAnalyticsTrends', function () {
    var o = options || {};
    var gran = o.granularity === 'month' ? 'month' : (isEmpty_(o.granularity) || o.granularity === 'week' ? 'week' : null);
    if (!gran) throw new ValidationError('granularity must be "week" or "month".');
    var n = isEmpty_(o.periods) ? 8 : Number(o.periods);
    if (!isFinite(n) || n < 1 || n > 26 || Math.floor(n) !== n) throw new ValidationError('periods must be a whole number from 1 to 26.');
    var ctx = analyticsContext_();
    var periods = recentPeriods_(gran, n, toDateKey_(new Date()));
    return {
      granularity: gran,
      periods: periods.map(function (p) { return periodGains_(p.start, p.end, ctx, p.label); }),
      hasData: ctx.rows.length > 0
    };
  });
}

/* ============================== Snapshot building ============================== */

/**
 * Validates input and returns an ANALYTICS record (not saved).
 * opts.now: ms; opts.dateOnlyNoon: a date without time becomes 12:00 (or now, if that is later today).
 */
function buildSnapshot_(d, episodesById, opts) {
  var episodeId = requireId_(d.episode_id, 'episode_id');
  if (!episodesById[episodeId]) throw new ValidationError('Episode "' + episodeId + '" not found.');
  var platform = normalizePlatform_(d.platform);
  if (!platform) throw new ValidationError('Unknown platform "' + (d.platform === undefined ? '' : d.platform) + '".');

  var when;
  if (isEmpty_(d.recorded_at)) {
    when = new Date(opts.now);
  } else {
    var s = String(d.recorded_at).trim();
    var dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
    when = parseDate_(dateOnly && opts.dateOnlyNoon ? s + 'T12:00:00' : s);
    if (!when) throw new ValidationError('"' + s + '" is not a valid date (use yyyy-MM-dd or yyyy-MM-dd HH:mm).');
    // Today's date without a time: noon may still be ahead, so use the current time instead.
    if (dateOnly && opts.dateOnlyNoon && s === toDateKey_(new Date(opts.now)) && when.getTime() > opts.now) when = new Date(opts.now);
  }
  if (when.getTime() > opts.now + FUTURE_GRACE_MS_) throw new ValidationError('The snapshot time is in the future.');
  // Whole minutes, so the same snapshot typed twice is recognised as a duplicate.
  when = new Date(Math.floor(when.getTime() / 60000) * 60000);

  var rec = { episode_id: episodeId, platform: platform, recorded_at: toIso_(when) };
  var any = false;
  ANALYTICS_INPUT_FIELDS_.forEach(function (f) {
    var v = d[f];
    if (v === null || v === undefined || String(v).trim() === '') { rec[f] = ''; return; }
    var num = typeof v === 'number' ? v : parseMetricNumber_(String(v), ANALYTICS_COUNT_FIELDS_.indexOf(f) !== -1);
    if (num === null || !isFinite(num)) throw new ValidationError(f + ': "' + v + '" is not a number.');
    if (num < 0) throw new ValidationError(f + ' cannot be negative.');
    if (ANALYTICS_COUNT_FIELDS_.indexOf(f) !== -1 && Math.floor(num) !== num) throw new ValidationError(f + ' must be a whole number.');
    if (f === 'retention' && num > 100) throw new ValidationError('retention is a percentage (0-100).');
    rec[f] = num;
    any = true;
  });
  if (!any) throw new ValidationError('Enter at least one metric.');
  var m = emptyMetrics_();
  addMetrics_(m, rec);
  var er = engagementRate_(m);
  rec.engagement_rate = er === null ? '' : er;
  return normalizeRecord_('ANALYTICS', rec);
}

/** Warnings (never errors) about a new snapshot compared with the existing ones. */
function snapshotWarnings_(rec, previous) {
  var before = previous.filter(function (p) { return p.recorded_at < rec.recorded_at; })
    .sort(function (a, b) { return a.recorded_at < b.recorded_at ? 1 : -1; })[0];
  if (!before) return [];
  var down = ANALYTICS_COUNT_FIELDS_.filter(function (f) {
    return rec[f] !== '' && before[f] !== '' && before[f] !== null && Number(rec[f]) < Number(before[f]);
  });
  return down.length ? ['Lower than the previous snapshot (' + before.recorded_at.slice(0, 10) + ') for: ' + down.join(', ') +
    '. Counters are cumulative totals; check the numbers.'] : [];
}

function normalizePlatform_(v) {
  var k = String(v === null || v === undefined ? '' : v).toLowerCase().replace(/[\s_\-]/g, '');
  if (!k) return '';
  var hit = '';
  Object.keys(PLATFORM_ALIASES_).forEach(function (p) {
    if (k === p.toLowerCase() || PLATFORM_ALIASES_[p].indexOf(k) !== -1) hit = p;
  });
  return hit;
}

/**
 * Parses "1.234", "1,234", "1 234", "12,5", "45%". Counts accept thousands
 * separators; decimals accept one comma or dot.
 * @return {number|null}
 */
function parseMetricNumber_(s, isCount) {
  var t = s.replace(/%$/, '').replace(/[\s\u00a0]/g, '');
  if (isCount && /^\d{1,3}([.,]\d{3})+$/.test(t)) return Number(t.replace(/[.,]/g, ''));  // 1.234 / 1,234,567
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.')); // 1.234,5
  if (/^\d{1,3}(,\d{3})+\.\d+$/.test(t)) return Number(t.replace(/,/g, ''));                   // 1,234.5
  if (/^\d+([.,]\d+)?$/.test(t)) return Number(t.replace(',', '.'));                            // 12 / 12,5 / 12.5
  return null;
}

/* ============================== CSV ============================== */

/** RFC 4180-style parser; detects ';' when the header has more ';' than ','. Strips a BOM. */
function parseCsv_(text) {
  var src = text.replace(/^﻿/, '');
  var firstLine = src.split(/\r?\n/)[0];
  var delim = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : (firstLine.indexOf('\t') !== -1 && firstLine.indexOf(',') === -1 ? '\t' : ',');
  var rows = [], row = [], cell = '', inQ = false;
  for (var i = 0; i < src.length; i++) {
    var c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
    } else if (c === '"') {
      inQ = true;
    } else if (c === delim) {
      row.push(cell); cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (inQ) throw new ValidationError('The CSV has an unclosed quote.');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** @return {Object} field → column index; throws when required columns are missing. */
function mapCsvHeader_(header) {
  var map = {};
  header.forEach(function (h, i) {
    var k = String(h).toLowerCase().replace(/^'/, '').replace(/[\s_\-()%]/g, '');
    Object.keys(CSV_HEADER_ALIASES_).forEach(function (f) {
      if (map[f] === undefined && (k === f.replace(/_/g, '') || CSV_HEADER_ALIASES_[f].indexOf(k) !== -1)) map[f] = i;
    });
  });
  var missing = [];
  if (map.episode_number === undefined && map.episode_id === undefined) missing.push('episode_number (or episode_id)');
  if (map.platform === undefined) missing.push('platform');
  if (map.recorded_at === undefined) missing.push('recorded_at (or date)');
  if (!ANALYTICS_INPUT_FIELDS_.some(function (f) { return map[f] !== undefined; })) missing.push('at least one metric column (views, likes, ...)');
  if (missing.length) throw new ValidationError('Missing column(s): ' + missing.join(', ') + '.');
  return map;
}

/** CSV cells → saveAnalytics-style input. Accepts dd/MM/yyyy dates and "#12"/"EP012" episode numbers. */
function csvRowToInput_(raw, episodesByNumber) {
  var input = {};
  if (raw.episode_id) input.episode_id = raw.episode_id;
  else {
    var num = String(raw.episode_number || '').replace(/^(#|ep)/i, '').replace(/^0+(?=\d)/, '');
    if (!/^\d+$/.test(num)) throw new ValidationError('Episode number "' + (raw.episode_number || '') + '" is not valid.');
    if (!episodesByNumber[num]) throw new ValidationError('Episode #' + num + ' does not exist.');
    input.episode_id = episodesByNumber[num].episode_id;
  }
  input.platform = raw.platform;
  var d = String(raw.recorded_at || '').trim();
  var dm = d.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (dm) d = dm[3] + '-' + pad2_(+dm[2]) + '-' + pad2_(+dm[1]) + (dm[4] ? ' ' + pad2_(+dm[4]) + ':' + dm[5] : '');
  if (!d) throw new ValidationError('The date is empty.');
  input.recorded_at = d;
  ANALYTICS_INPUT_FIELDS_.forEach(function (f) { if (raw[f] !== undefined) input[f] = raw[f]; });
  return input;
}

/* ============================== Trends ============================== */

function analyticsContext_() {
  var rows = dbFindAll_('ANALYTICS');
  var byPair = {};
  rows.forEach(function (r) { (byPair[r.episode_id + '|' + r.platform] = byPair[r.episode_id + '|' + r.platform] || []).push(r); });
  Object.keys(byPair).forEach(function (k) {
    byPair[k].sort(function (a, b) { return a.recorded_at < b.recorded_at ? -1 : (a.recorded_at > b.recorded_at ? 1 : 0); });
  });
  var published = {};
  dbFindAll_('PUBLISHING').forEach(function (p) {
    if (p.status === 'PUBLISHED' && p.published_at) published[p.episode_id + '|' + p.platform] = String(p.published_at).slice(0, 10);
  });
  var episodes = {};
  dbFindAll_('EPISODES').forEach(function (e) { episodes[e.episode_id] = e; });
  return { rows: rows, byPair: byPair, published: published, episodes: episodes,
    publications: dbFindAll_('PUBLISHING') };
}

/** The last n periods ending with the one containing today. Each: {start, end (inclusive keys), label}. */
function recentPeriods_(gran, n, today) {
  var out = [];
  if (gran === 'week') {
    var start = weekStart_(today);
    for (var i = n - 1; i >= 0; i--) {
      var s = addDaysKey_(start, -7 * i);
      out.push({ start: s, end: addDaysKey_(s, 6), label: s });
    }
  } else {
    var y = +today.slice(0, 4), m = +today.slice(5, 7);
    for (var j = n - 1; j >= 0; j--) {
      var mm = m - j, yy = y;
      while (mm < 1) { mm += 12; yy--; }
      var first = yy + '-' + pad2_(mm) + '-01';
      var nextFirst = mm === 12 ? (yy + 1) + '-01-01' : yy + '-' + pad2_(mm + 1) + '-01';
      out.push({ start: first, end: addDaysKey_(nextFirst, -1), label: first.slice(0, 7) });
    }
  }
  return out;
}

/**
 * Gains between the last snapshot before `start` (baseline) and the last
 * snapshot on or before `end`, per episode+platform pair. A pair without a
 * baseline counts from 0 only when it was published on/after `start` (a new
 * video); otherwise it is "incomplete" and left out.
 */
function periodGains_(start, end, ctx, label) {
  var platforms = {}, episodes = {};
  ENUMS.PLATFORM.forEach(function (p) { platforms[p] = { gains: emptyMetrics_(), pairs: 0 }; });
  var totals = emptyMetrics_(), incomplete = 0, pairs = 0;
  Object.keys(ctx.byPair).forEach(function (k) {
    var list = ctx.byPair[k];
    var base = null, last = null;
    list.forEach(function (r) {
      var day = String(r.recorded_at).slice(0, 10);
      if (day < start) base = r;
      if (day >= start && day <= end) last = r;
    });
    if (!last) return; // no snapshot in this period
    var platform = last.platform, epId = last.episode_id;
    var pub = ctx.published[k];
    var isNew = !base && pub && pub >= start && pub <= end;
    if (!base && !isNew) { incomplete++; return; }
    var gain = {};
    ANALYTICS_COUNT_FIELDS_.forEach(function (f) {
      var now = last[f], then = base ? base[f] : 0;
      gain[f] = (now === '' || now === null || then === '' || then === null) ? '' : Math.max(0, Number(now) - Number(then));
    });
    pairs++;
    addMetrics_(totals, gain);
    addMetrics_(platforms[platform].gains, gain);
    platforms[platform].pairs++;
    if (!episodes[epId]) {
      var ep = ctx.episodes[epId];
      episodes[epId] = { episode_id: epId, episode_number: ep ? ep.episode_number : '', title: ep ? ep.title : '(deleted episode)', gains: emptyMetrics_(), platforms: [] };
    }
    addMetrics_(episodes[epId].gains, gain);
    episodes[epId].platforms.push(platform);
  });
  var ranking = Object.keys(episodes).map(function (k) {
    var e = episodes[k];
    e.engagementRate = engagementRate_(e.gains);
    return e;
  }).filter(function (e) { return e.gains.views.count > 0; })
    .sort(function (a, b) { return b.gains.views.sum - a.gains.views.sum; });
  Object.keys(platforms).forEach(function (p) { platforms[p].engagementRate = engagementRate_(platforms[p].gains); });
  var publishedInPeriod = ctx.publications.filter(function (p) {
    var d = String(p.published_at || '').slice(0, 10);
    return p.status === 'PUBLISHED' && d >= start && d <= end;
  }).length;
  return { label: label, start: start, end: end, totals: totals, engagementRate: engagementRate_(totals),
    platforms: platforms, topEpisodes: ranking.slice(0, 5), pairs: pairs, incomplete: incomplete,
    publishedCount: publishedInPeriod };
}
