/**
 * AnalyticsService.gs — read-only analytics summary (Phase 1).
 * -----------------------------------------------------------------------------
 * Public: getAnalyticsData (alias getAnalyticsSummary).
 * Manual entry, CSV import and trends: AnalyticsInput.gs. Weekly report: WeeklyReport.gs.
 *
 * ANALYTICS rows are snapshots: each row holds the cumulative counters of one
 * episode on one platform at `recorded_at`. Summing every snapshot would count
 * the same views several times, so totals use only the LATEST snapshot of each
 * episode + platform pair. Nothing is estimated or filled in: empty cells stay
 * missing and are reported as such.
 */

var METRICS_ = ['views', 'likes', 'comments', 'shares', 'followers'];

/**
 * @return data: { hasData, snapshotCount, lastRecordedAt, totals, engagementRate,
 *   byPlatform, topEpisodes, missing }
 */
function getAnalyticsData() {
  return apiCall_('getAnalyticsData', function () { return computeAnalytics_(); });
}

/** Builds the analytics summary (shared by getAnalyticsData and the overview). */
function computeAnalytics_() {
  {
    var rows = dbFindAll_('ANALYTICS');
    if (!rows.length) {
      return { hasData: false, snapshotCount: 0 };
    }
    var episodes = {};
    dbFindAll_('EPISODES').forEach(function (e) { episodes[e.episode_id] = e; });

    // Latest snapshot per episode + platform.
    var latest = {};
    var lastRecordedAt = '';
    rows.forEach(function (r) {
      var k = r.episode_id + '|' + r.platform;
      if (!latest[k] || r.recorded_at > latest[k].recorded_at) latest[k] = r;
      if (r.recorded_at > lastRecordedAt) lastRecordedAt = r.recorded_at;
    });
    var snaps = Object.keys(latest).map(function (k) { return latest[k]; });

    var totals = emptyMetrics_();
    var byPlatform = {};
    ENUMS.PLATFORM.forEach(function (p) { byPlatform[p] = { label: PLATFORM_LABELS[p], metrics: emptyMetrics_(), episodes: 0 }; });
    var byEpisode = {};

    snaps.forEach(function (s) {
      addMetrics_(totals, s);
      if (byPlatform[s.platform]) {
        addMetrics_(byPlatform[s.platform].metrics, s);
        byPlatform[s.platform].episodes++;
      }
      if (!byEpisode[s.episode_id]) {
        var ep = episodes[s.episode_id];
        byEpisode[s.episode_id] = {
          episode_id: s.episode_id,
          episode_number: ep ? ep.episode_number : '',
          title: ep ? ep.title : '(deleted episode)',
          metrics: emptyMetrics_(),
          platforms: []
        };
      }
      addMetrics_(byEpisode[s.episode_id].metrics, s);
      byEpisode[s.episode_id].platforms.push(s.platform);
    });

    Object.keys(byPlatform).forEach(function (p) {
      byPlatform[p].engagementRate = engagementRate_(byPlatform[p].metrics);
    });
    var ranking = Object.keys(byEpisode).map(function (k) {
      var e = byEpisode[k];
      e.engagementRate = engagementRate_(e.metrics);
      return e;
    }).filter(function (e) { return e.metrics.views.count > 0; });
    ranking.sort(function (a, b) { return b.metrics.views.sum - a.metrics.views.sum; });

    return {
      hasData: true,
      snapshotCount: rows.length,
      pairCount: snaps.length,
      lastRecordedAt: lastRecordedAt,
      totals: totals,
      engagementRate: engagementRate_(totals),
      byPlatform: byPlatform,
      topEpisodes: ranking.slice(0, 10)
    };
  }
}

/** Alias kept for the name used in the master specification. */
function getAnalyticsSummary() {
  return getAnalyticsData();
}

/* ============================== Helpers ============================== */

/** Each metric tracks its sum and how many snapshots actually had a value. */
function emptyMetrics_() {
  var m = {};
  METRICS_.forEach(function (k) { m[k] = { sum: 0, count: 0 }; });
  return m;
}

function addMetrics_(target, snap) {
  METRICS_.forEach(function (k) {
    if (snap[k] !== '' && snap[k] !== null && snap[k] !== undefined && isFinite(Number(snap[k]))) {
      target[k].sum += Number(snap[k]);
      target[k].count++;
    }
  });
}

/**
 * (likes + comments + shares) / views × 100, rounded to 2 decimals.
 * Returns null unless views and all three interaction counts were recorded
 * for the same set of snapshots, so a partial dataset never looks complete.
 */
function engagementRate_(m) {
  if (!m.views.count || m.views.sum <= 0) return null;
  var n = m.views.count;
  if (m.likes.count !== n || m.comments.count !== n || m.shares.count !== n) return null;
  return Math.round((m.likes.sum + m.comments.sum + m.shares.sum) / m.views.sum * 10000) / 100;
}
