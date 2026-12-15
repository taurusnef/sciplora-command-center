/**
 * DashboardService.gs — Overview page data and app bootstrap (Phase 1).
 * -----------------------------------------------------------------------------
 * Public: getAppBootstrap, getDashboardSummary.
 * Every number comes from the database; nothing is hardcoded or estimated.
 */

/**
 * Static app information the UI needs once at startup.
 * Never returns Script Properties or IDs of private resources other than
 * those the owner already sees in SETTINGS.
 */
function getAppBootstrap() {
  return apiCall_('getAppBootstrap', function () {
    getDatabase_(); // fails with a clear message if setupDatabase() never ran
    var email = '';
    try { email = Session.getActiveUser().getEmail() || ''; } catch (e) { email = ''; }
    return {
      appName: CONFIG.APP_NAME,
      appVersion: CONFIG.APP_VERSION,
      timezone: CONFIG.TIMEZONE,
      brandName: getSetting_('brand_name', 'SciPlora'),
      brandTagline: getSetting_('brand_tagline', ''),
      userEmail: email,
      enums: ENUMS,
      platformLabels: PLATFORM_LABELS,
      productionSteps: PRODUCTION_STEPS,
      statusGroups: EPISODE_STATUS_GROUPS,
      platformsEnabled: enabledPlatforms_(),
      driveRootUrl: (function () { var f = getRootFolder_(); return f ? f.getUrl() : ''; })(),
      captionLimits: CAPTION_LIMITS,
      today: toDateKey_(new Date())
    };
  });
}

/**
 * Overview page: summary cards, pipeline, 7-day calendar, upcoming list,
 * recent activity, platform overview, weekly progress, performance summary.
 */
function getDashboardSummary() {
  return apiCall_('getDashboardSummary', function () {
    var now = nowIso_();
    var episodes = dbFindAll_('EPISODES');
    var pubs = dbFindAll_('PUBLISHING');
    var epById = {};
    episodes.forEach(function (e) { epById[e.episode_id] = e; });
    var platforms = enabledPlatforms_();

    // --- Summary cards ---
    var countStatus = function (list) {
      return episodes.filter(function (e) { return list.indexOf(e.status) !== -1; }).length;
    };
    var openStatuses = ['DRAFT', 'READY', 'SCHEDULED'];
    var upcoming = pubs.filter(function (p) {
      return p.scheduled_at && p.scheduled_at >= now && openStatuses.indexOf(p.status) !== -1;
    }).sort(function (a, b) { return a.scheduled_at < b.scheduled_at ? -1 : 1; });

    var cards = {
      totalEpisodes: episodes.length,
      inProduction: countStatus(EPISODE_STATUS_GROUPS.IN_PRODUCTION),
      readyToPublish: countStatus(['READY TO PUBLISH']),
      published: countStatus(['PUBLISHED']),
      upcomingSchedules: upcoming.length,
      platformsEnabled: platforms.length
    };

    // --- Pipeline ---
    var pipeline = EPISODE_STATUS_GROUPS.PIPELINE.concat(EPISODE_STATUS_GROUPS.SIDE).map(function (s) {
      return { status: s, count: countStatus([s]) };
    });

    // --- Upcoming + 7-day calendar ---
    var describe = function (p) {
      var ep = epById[p.episode_id];
      return {
        publication_id: p.publication_id, platform: p.platform, status: p.status,
        scheduled_at: p.scheduled_at, episode_id: p.episode_id,
        episode_number: ep ? ep.episode_number : '', episode_title: ep ? ep.title : '(deleted episode)'
      };
    };
    var days = [];
    var todayStart = parseDate_(toDateKey_(new Date()));
    for (var i = 0; i < 7; i++) {
      var d = new Date(todayStart.getTime() + i * 86400000);
      var key = toDateKey_(d);
      days.push({
        date: key,
        items: pubs.filter(function (p) { return p.scheduled_at && p.scheduled_at.slice(0, 10) === key && p.status !== 'CANCELLED'; }).map(describe)
      });
    }

    // --- Platform overview ---
    var platformOverview = platforms.map(function (pl) {
      var row = { platform: pl, label: PLATFORM_LABELS[pl], total: 0 };
      ENUMS.PUBLICATION_STATUS.forEach(function (s) { row[s] = 0; });
      pubs.forEach(function (p) { if (p.platform === pl) { row.total++; row[p.status]++; } });
      return row;
    });

    // --- Weekly progress (Monday–Sunday, Asia/Jakarta) ---
    var week = currentWeekBounds_();
    var weekPubs = pubs.filter(function (p) {
      return p.status === 'PUBLISHED' && p.published_at >= week.start && p.published_at < week.end;
    });
    var weekEpisodes = {};
    weekPubs.forEach(function (p) { weekEpisodes[p.episode_id] = true; });
    var target = Number(getSetting_('publishing_target_per_week', 3)) || 0;

    // --- Performance summary ---
    var analytics = computeAnalytics_();
    var performance = analytics.hasData ? {
      hasData: true,
      views: analytics.totals.views,
      likes: analytics.totals.likes,
      engagementRate: analytics.engagementRate,
      lastRecordedAt: analytics.lastRecordedAt,
      topEpisode: analytics.topEpisodes[0] || null
    } : { hasData: false };

    return {
      generatedAt: now,
      cards: cards,
      pipeline: pipeline,
      upcoming: upcoming.slice(0, 6).map(describe),
      calendar: days,
      platformOverview: platformOverview,
      weekly: {
        weekStart: week.start.slice(0, 10),
        weekEnd: toDateKey_(new Date(parseDate_(week.end).getTime() - 86400000)),
        target: target,
        publishedEpisodes: Object.keys(weekEpisodes).length,
        publishedPosts: weekPubs.length
      },
      recentActivity: getRecentActivity_(8),
      performance: performance
    };
  });
}

/** @return {{start: string, end: string}} ISO bounds of the current Mon–Sun week (end exclusive). */
function currentWeekBounds_() {
  var todayStart = parseDate_(toDateKey_(new Date())); // 00:00 Jakarta today
  // Weekday in Jakarta: shift by +7h, then read the UTC weekday (0 = Sunday).
  var weekday = new Date(todayStart.getTime() + 7 * 3600000).getUTCDay();
  var monday = new Date(todayStart.getTime() - ((weekday + 6) % 7) * 86400000);
  return { start: toIso_(monday), end: toIso_(new Date(monday.getTime() + 7 * 86400000)) };
}
