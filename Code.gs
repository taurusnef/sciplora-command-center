/**
 * Code.gs — public entry points for SciPlora Command Center.
 * -----------------------------------------------------------------------------
 * Only thin wrappers live here; logic lives in the service files.
 * Every public function returns { success, data, message }.
 *
 * Phase 0: setupDatabase, verifyDatabase, getSystemHealth.
 * Phase 1: doGet() + include() (web app). The dashboard API lives in
 *          DashboardService, EpisodeService, ProductionService,
 *          PublishingService, AnalyticsService and SettingsService.
 * Phase 2: automation — approveEpisode/createEpisodeFolder (AUTO-01),
 *          generateCaptions/updateCaption (AUTO-02), production monitor inside
 *          updateProductionChecklist (AUTO-03), runDailyJobs/setupTriggers
 *          (AUTO-04, Scheduler.gs) and validateReadyToPublish (AUTO-05).
 */

/**
 * Web app entry point. Access is limited by appsscript.json
 * (webapp.access = MYSELF), so only the owner can open the dashboard.
 */
function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle(CONFIG.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/**
 * Inlines another HTML file into a template: <?!= include('Styles'); ?>
 * Only used with fixed file names from our own templates.
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Initializes (or repairs) the whole system. Safe to run any number of times:
 * existing sheets, rows and settings are never cleared or overwritten.
 *   1. Find/create Drive root folder SCIPLORA_COMMAND_CENTER.
 *   2. Find/create spreadsheet SCIPLORA_DATABASE inside it.
 *   3. Create missing sheets, write missing headers, append missing columns.
 *   4. Seed missing default settings.
 * Run from the Apps Script editor the first time (it triggers authorization).
 */
function setupDatabase() {
  var response = apiCall_('setupDatabase', function () {
    return withLock_(function () {
      var root = ensureRootFolder_();
      var db = ensureDatabaseSpreadsheet_(root.folder);
      var sheets = setupSchema_(db.spreadsheet);
      var failed = Object.keys(sheets).filter(function (k) { return sheets[k].status === 'error'; });

      var settingsAdded = [];
      if (sheets.SETTINGS.status !== 'error') {
        settingsAdded = seedDefaultSettings_();
        if (getSetting_('drive_root_folder_id', '') !== root.folder.getId()) {
          setSetting_('drive_root_folder_id', root.folder.getId());
        }
      }

      var data = {
        spreadsheetId: db.spreadsheet.getId(),
        spreadsheetUrl: db.spreadsheet.getUrl(),
        spreadsheetCreated: db.created,
        rootFolderId: root.folder.getId(),
        rootFolderUrl: root.folder.getUrl(),
        rootFolderCreated: root.created,
        sheets: sheets,
        settingsAdded: settingsAdded
      };
      if (failed.length) {
        // apiCall_ records this failure in ACTIVITY_LOG.
        throw new Error('Setup incomplete. Problem sheets: ' + failed.map(function (k) {
          return k + ' (' + sheets[k].detail + ')';
        }).join('; '));
      }
      logActivity_('setupDatabase', 'SYSTEM', db.spreadsheet.getId(),
        'Database ready. Settings added: ' + settingsAdded.length, 'SUCCESS');
      return respond_(data, db.created ? 'Database created.' : 'Database verified and up to date.');
    });
  });
  console.log(JSON.stringify(response, null, 2));
  return response;
}

/**
 * Read-only health check of the database structure and data integrity.
 * data.healthy is false when any issue is found (warnings do not count).
 */
function verifyDatabase() {
  var response = apiCall_('verifyDatabase', function () {
    var ss = getDatabase_();
    var result = verifySchema_(ss);
    result.spreadsheetId = ss.getId();
    return respond_(result, result.healthy ? 'Database is healthy.' :
      'Database has ' + result.issues.length + ' issue(s).');
  });
  console.log(JSON.stringify(response, null, 2));
  return response;
}

/**
 * System status summary: database, Drive root, triggers, mail quota.
 * Read-only; never creates anything.
 */
function getSystemHealth() {
  return apiCall_('getSystemHealth', function () {
    var props = PropertiesService.getScriptProperties();
    var health = {
      appVersion: CONFIG.APP_VERSION,
      timezone: CONFIG.TIMEZONE,
      checkedAt: nowIso_(),
      databaseConfigured: !!props.getProperty(CONFIG.PROP_DB_ID),
      database: null,
      rootFolderAccessible: !!getRootFolder_(),
      triggers: ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }),
      mailQuotaRemaining: MailApp.getRemainingDailyQuota()
    };
    if (health.databaseConfigured) {
      var v = verifySchema_(getDatabase_());
      health.database = { healthy: v.healthy, issues: v.issues, warnings: v.warnings };
    }
    return health;
  });
}
