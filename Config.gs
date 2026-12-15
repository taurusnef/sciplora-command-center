/**
 * Config.gs — SciPlora Command Center
 * -----------------------------------------------------------------------------
 * Single source of truth for system constants, enums, and the database schema.
 *
 * Every sheet is described in SCHEMA. The database layer (Database.gs) reads
 * this object to create sheets, verify headers, validate records, generate IDs
 * and enforce uniqueness. To add a column: append it to the END of `columns`
 * (setupDatabase() appends missing trailing columns without touching data).
 * Never reorder or rename existing columns once real data exists.
 */

var CONFIG = Object.freeze({
  APP_NAME: 'SciPlora Command Center',
  APP_VERSION: '0.6.0-phase5',
  TIMEZONE: 'Asia/Jakarta',
  TZ_OFFSET: '+07:00', // Asia/Jakarta has no daylight saving time.

  DB_NAME: 'SCIPLORA_DATABASE',
  DRIVE_ROOT_NAME: 'SCIPLORA_COMMAND_CENTER',

  // Script Properties keys (never stored in the spreadsheet).
  PROP_DB_ID: 'SCIPLORA_DB_ID',
  PROP_ROOT_FOLDER_ID: 'SCIPLORA_ROOT_FOLDER_ID',

  LOCK_TIMEOUT_MS: 15000,

  EPISODE_SUBFOLDERS: Object.freeze([
    '01_Script', '02_Voiceover', '03_Assets', '04_Animation',
    '05_Render', '06_Cover', '07_Social_Media'
  ])
});

/** Enumerations shared by backend and (later) frontend. */
var ENUMS = Object.freeze({
  EPISODE_STATUS: Object.freeze([
    'IDEA', 'APPROVED', 'SCRIPT READY', 'ASSET READY', 'ANIMATION',
    'RENDERING', 'REVIEW', 'READY TO PUBLISH', 'PUBLISHED', 'ON HOLD', 'REJECTED'
  ]),
  PRODUCTION_STEP_STATUS: Object.freeze(['PENDING', 'IN_PROGRESS', 'DONE']),
  PUBLICATION_STATUS: Object.freeze([
    'DRAFT', 'READY', 'SCHEDULED', 'PUBLISHED', 'FAILED', 'CANCELLED'
  ]),
  SCHEDULE_STATUS: Object.freeze(['PENDING', 'NOTIFIED', 'DONE', 'CANCELLED']),
  PLATFORM: Object.freeze(['YOUTUBE', 'INSTAGRAM', 'TIKTOK', 'FACEBOOK']),
  ASSET_TYPE: Object.freeze([
    'SCRIPT', 'VOICEOVER', 'ASSET', 'ANIMATION', 'VIDEO', 'COVER', 'SOCIAL', 'OTHER'
  ]),
  ASSET_STATUS: Object.freeze(['MISSING', 'DRAFT', 'FINAL', 'ARCHIVED']),
  IDEA_STATUS: Object.freeze(['NEW', 'SHORTLISTED', 'CONVERTED', 'DISCARDED']),
  PRIORITY: Object.freeze(['LOW', 'MEDIUM', 'HIGH']),
  LOG_RESULT: Object.freeze(['SUCCESS', 'FAILURE', 'INFO'])
});

/** Human labels for platforms (used by UI and captions in later phases). */
var PLATFORM_LABELS = Object.freeze({
  YOUTUBE: 'YouTube Shorts',
  INSTAGRAM: 'Instagram Reels',
  TIKTOK: 'TikTok',
  FACEBOOK: 'Facebook Reels'
});

/**
 * Database schema.
 *
 * Field meanings:
 *   columns    ordered header row (exact strings written to row 1)
 *   idField    primary key column; IDs are generated as `${idPrefix}-XXXXXXXX`
 *   required   columns that must be non-empty on insert
 *   unique     list of column groups; each group must be unique across rows
 *              (e.g. [['episode_id','platform']] = one row per episode+platform)
 *   enums      column -> allowed values
 *   numbers    columns that must hold numbers (or be empty)
 *   booleans   columns stored as TRUE/FALSE
 *   timestamps columns stored as ISO-8601 strings with +07:00 offset
 *   autoCreated / autoUpdated  timestamp columns filled automatically
 *   appendOnly rows can never be updated or deleted (history preservation)
 */
var SCHEMA = Object.freeze({
  EPISODES: {
    columns: ['episode_id', 'episode_number', 'title', 'category', 'topic', 'hook',
      'description', 'story_summary', 'status', 'drive_folder_id', 'created_at', 'updated_at'],
    idField: 'episode_id', idPrefix: 'EP',
    required: ['episode_number', 'title', 'status'],
    unique: [['episode_number']],
    enums: { status: ENUMS.EPISODE_STATUS },
    numbers: ['episode_number'],
    timestamps: ['created_at', 'updated_at'],
    autoCreated: 'created_at', autoUpdated: 'updated_at'
  },
  PRODUCTION: {
    columns: ['production_id', 'episode_id', 'script_status', 'voiceover_status',
      'assets_status', 'animation_status', 'cover_status', 'render_status',
      'review_status', 'completion_percentage', 'updated_at'],
    idField: 'production_id', idPrefix: 'PRD',
    required: ['episode_id'],
    unique: [['episode_id']],
    enums: {
      script_status: ENUMS.PRODUCTION_STEP_STATUS, voiceover_status: ENUMS.PRODUCTION_STEP_STATUS,
      assets_status: ENUMS.PRODUCTION_STEP_STATUS, animation_status: ENUMS.PRODUCTION_STEP_STATUS,
      cover_status: ENUMS.PRODUCTION_STEP_STATUS, render_status: ENUMS.PRODUCTION_STEP_STATUS,
      review_status: ENUMS.PRODUCTION_STEP_STATUS
    },
    numbers: ['completion_percentage'],
    timestamps: ['updated_at'],
    autoUpdated: 'updated_at'
  },
  PUBLISHING: {
    columns: ['publication_id', 'episode_id', 'platform', 'scheduled_at', 'caption',
      'hashtags', 'video_url', 'cover_url', 'status', 'published_at', 'post_url',
      'platform_post_id', 'last_error'],
    idField: 'publication_id', idPrefix: 'PUB',
    required: ['episode_id', 'platform', 'status'],
    unique: [['episode_id', 'platform']],
    enums: { platform: ENUMS.PLATFORM, status: ENUMS.PUBLICATION_STATUS },
    timestamps: ['scheduled_at', 'published_at']
  },
  CAPTIONS: {
    columns: ['caption_id', 'episode_id', 'platform', 'title', 'description',
      'hashtags', 'cta', 'created_at', 'updated_at'],
    idField: 'caption_id', idPrefix: 'CAP',
    required: ['episode_id', 'platform'],
    unique: [['episode_id', 'platform']],
    enums: { platform: ENUMS.PLATFORM },
    timestamps: ['created_at', 'updated_at'],
    autoCreated: 'created_at', autoUpdated: 'updated_at'
  },
  SCHEDULE: {
    columns: ['schedule_id', 'episode_id', 'platform', 'scheduled_at', 'status',
      'notification_sent', 'created_at'],
    idField: 'schedule_id', idPrefix: 'SCH',
    required: ['episode_id', 'platform', 'scheduled_at', 'status'],
    unique: [['episode_id', 'platform', 'scheduled_at']],
    enums: { platform: ENUMS.PLATFORM, status: ENUMS.SCHEDULE_STATUS },
    booleans: ['notification_sent'],
    timestamps: ['scheduled_at', 'created_at'],
    autoCreated: 'created_at'
  },
  ANALYTICS: {
    columns: ['analytics_id', 'episode_id', 'platform', 'recorded_at', 'views',
      'likes', 'comments', 'shares', 'followers', 'watch_time', 'retention',
      'engagement_rate'],
    idField: 'analytics_id', idPrefix: 'ANL',
    required: ['episode_id', 'platform', 'recorded_at'],
    // One snapshot per episode+platform+timestamp. Snapshots are never edited.
    unique: [['episode_id', 'platform', 'recorded_at']],
    enums: { platform: ENUMS.PLATFORM },
    numbers: ['views', 'likes', 'comments', 'shares', 'followers', 'watch_time',
      'retention', 'engagement_rate'],
    timestamps: ['recorded_at'],
    appendOnly: true
  },
  ASSETS: {
    columns: ['asset_id', 'episode_id', 'asset_type', 'asset_name', 'drive_file_id',
      'drive_url', 'status', 'created_at'],
    idField: 'asset_id', idPrefix: 'AST',
    required: ['episode_id', 'asset_type', 'asset_name', 'status'],
    unique: [['drive_file_id']],
    enums: { asset_type: ENUMS.ASSET_TYPE, status: ENUMS.ASSET_STATUS },
    timestamps: ['created_at'],
    autoCreated: 'created_at'
  },
  IDEAS: {
    columns: ['idea_id', 'title', 'category', 'topic', 'description', 'priority',
      'status', 'created_at'],
    idField: 'idea_id', idPrefix: 'IDA',
    required: ['title', 'status'],
    unique: [['title']],
    enums: { priority: ENUMS.PRIORITY, status: ENUMS.IDEA_STATUS },
    timestamps: ['created_at'],
    autoCreated: 'created_at'
  },
  SETTINGS: {
    columns: ['setting_key', 'setting_value', 'category', 'description', 'updated_at'],
    // Settings use their human-readable key as primary key (no generated ID).
    idField: 'setting_key', idPrefix: null,
    required: ['setting_key', 'category'],
    unique: [['setting_key']],
    timestamps: ['updated_at'],
    autoUpdated: 'updated_at'
  },
  ACTIVITY_LOG: {
    columns: ['log_id', 'timestamp', 'action', 'entity_type', 'entity_id',
      'description', 'result', 'error_message'],
    idField: 'log_id', idPrefix: 'LOG',
    required: ['timestamp', 'action', 'result'],
    unique: [],
    enums: { result: ENUMS.LOG_RESULT },
    timestamps: ['timestamp'],
    appendOnly: true
  }
});

/** Sheet creation order (also the tab order in the spreadsheet). */
var SHEET_ORDER = Object.freeze([
  'EPISODES', 'PRODUCTION', 'PUBLISHING', 'CAPTIONS', 'SCHEDULE',
  'ANALYTICS', 'ASSETS', 'IDEAS', 'SETTINGS', 'ACTIVITY_LOG'
]);

/**
 * Default settings seeded by setupDatabase(). A key is only written if it does
 * not already exist, so user edits are never overwritten by re-running setup.
 * Values are strings; JSON values are parsed by getSetting_().
 */
var DEFAULT_SETTINGS = Object.freeze([
  ['brand_name', 'SciPlora', 'brand', 'Brand name'],
  ['brand_tagline', 'Play • Explore • Discover', 'brand', 'Brand tagline'],
  ['brand_mascot', 'Phoebe', 'brand', 'Character mascot'],
  ['brand_language', 'id', 'brand', 'Default content language (ISO 639-1)'],
  ['brand_audience', 'Anak usia 3–5 tahun dan orang tua', 'brand', 'Target audience'],
  ['brand_colors', '["#F5EFE5","#E6D4BD","#B68D68","#6F5544","#33302C"]', 'brand', 'Brand palette (JSON array)'],
  ['video_format', '9:16 1080x1920', 'brand', 'Primary video format'],
  ['publishing_target_per_week', '3', 'schedule', 'Target videos per week'],
  ['publishing_days', '["MON","WED","FRI"]', 'schedule', 'Preferred publishing days (JSON array)'],
  ['publishing_time', '17:00', 'schedule', 'Preferred publishing time (HH:mm, Asia/Jakarta)'],
  ['daily_job_hour', '7', 'schedule', 'Hour (0-23) for the daily reminder trigger'],
  ['weekly_report_hour', '8', 'schedule', 'Hour (0-23) for the Monday report trigger'],
  ['notification_email', '', 'notification', 'Notification recipient (empty = script owner)'],
  ['hashtags_default', '#SciPlora #BelajarSains #AnakCerdas #EdukasiAnak', 'template', 'Default hashtags for all platforms'],
  ['hashtags_youtube', '#Shorts #SainsAnak', 'template', 'Extra YouTube hashtags'],
  ['hashtags_instagram', '#Reels #ParentingIndonesia', 'template', 'Extra Instagram hashtags'],
  ['hashtags_tiktok', '#FYP #BelajarDiTikTok', 'template', 'Extra TikTok hashtags'],
  ['hashtags_facebook', '#Reels #KeluargaIndonesia', 'template', 'Extra Facebook hashtags'],
  ['cta_default', 'Ikuti SciPlora untuk petualangan sains seru bersama Phoebe!', 'template', 'Default call to action'],
  ['platforms_enabled', '["YOUTUBE","INSTAGRAM","TIKTOK","FACEBOOK"]', 'platform', 'Active platforms (JSON array)'],
  ['drive_root_folder_id', '', 'system', 'Drive root folder ID (filled by setupDatabase)'],
  ['schema_version', '1', 'system', 'Database schema version'],
  // Phase 2 (appended). Seeded by setupDatabase() only when missing.
  ['production_auto_status', 'true', 'automation', 'Move episode status forward automatically from the production checklist (true/false)']
]);

/* ============================================================================
 * Phase 1 additions (dashboard). Appended only; nothing above was changed.
 * ==========================================================================*/

/** Episode statuses that count as "in production" on the dashboard. */
var EPISODE_STATUS_GROUPS = Object.freeze({
  IN_PRODUCTION: Object.freeze(['APPROVED', 'SCRIPT READY', 'ASSET READY', 'ANIMATION', 'RENDERING', 'REVIEW']),
  // The main pipeline, in order (ON HOLD / REJECTED sit outside it).
  PIPELINE: Object.freeze(['IDEA', 'APPROVED', 'SCRIPT READY', 'ASSET READY', 'ANIMATION',
    'RENDERING', 'REVIEW', 'READY TO PUBLISH', 'PUBLISHED']),
  SIDE: Object.freeze(['ON HOLD', 'REJECTED'])
});

/** The seven production checklist steps, mapped to PRODUCTION columns. */
var PRODUCTION_STEPS = Object.freeze([
  Object.freeze({ field: 'script_status', label: 'Script' }),
  Object.freeze({ field: 'voiceover_status', label: 'Voice-over' }),
  Object.freeze({ field: 'assets_status', label: 'Assets' }),
  Object.freeze({ field: 'animation_status', label: 'Animation' }),
  Object.freeze({ field: 'cover_status', label: 'Cover' }),
  Object.freeze({ field: 'render_status', label: 'Render' }),
  Object.freeze({ field: 'review_status', label: 'Review' })
]);

/**
 * How the Settings page groups keys. Keys not listed fall into "general".
 * Read-only keys can be viewed but never changed from the dashboard.
 */
var SETTINGS_UI = Object.freeze({
  GROUPS: Object.freeze([
    Object.freeze({ id: 'brand', label: 'Brand identity', keys: ['brand_name', 'brand_tagline', 'brand_mascot', 'brand_language', 'brand_audience', 'brand_colors', 'video_format'] }),
    Object.freeze({ id: 'publishing', label: 'Publishing preferences', keys: ['publishing_target_per_week', 'publishing_days', 'publishing_time', 'cta_default'] }),
    Object.freeze({ id: 'platform', label: 'Platform configuration', keys: ['platforms_enabled'] }),
    Object.freeze({ id: 'schedule', label: 'Schedule & automation', keys: ['daily_job_hour', 'weekly_report_hour', 'production_auto_status'] }),
    Object.freeze({ id: 'notification', label: 'Notification settings', keys: ['notification_email'] }),
    Object.freeze({ id: 'hashtags', label: 'Default hashtags', keys: ['hashtags_default', 'hashtags_youtube', 'hashtags_instagram', 'hashtags_tiktok', 'hashtags_facebook'] }),
    Object.freeze({ id: 'general', label: 'General application settings', keys: ['drive_root_folder_id', 'schema_version'] })
  ]),
  READ_ONLY: Object.freeze(['drive_root_folder_id', 'schema_version'])
});

var WEEKDAYS = Object.freeze(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);


/* ============================================================================
 * Phase 2 additions (automation). Appended only.
 * ==========================================================================*/

/**
 * Drive layout of an episode folder. `kind` tells the Drive validator what a
 * subfolder should contain; `required` marks files that must exist before an
 * episode is ready to publish (missing ones block), the others only warn.
 */
var EPISODE_FOLDER_RULES = Object.freeze([
  Object.freeze({ name: '01_Script', kind: 'document', label: 'Script', required: false }),
  Object.freeze({ name: '02_Voiceover', kind: 'audio', label: 'Voice-over', required: false }),
  Object.freeze({ name: '03_Assets', kind: 'any', label: 'Assets', required: false }),
  Object.freeze({ name: '04_Animation', kind: 'any', label: 'Animation', required: false }),
  Object.freeze({ name: '05_Render', kind: 'video', label: 'Rendered video', required: true }),
  Object.freeze({ name: '06_Cover', kind: 'image', label: 'Cover image', required: true }),
  Object.freeze({ name: '07_Social_Media', kind: 'any', label: 'Social media', required: false })
]);

/**
 * AUTO-03: the furthest status the checklist supports. Evaluated top-down;
 * the first matching rule wins. Status only ever moves forward, and only for
 * episodes already in the production band (APPROVED … READY TO PUBLISH).
 */
var PRODUCTION_STATUS_BAND = Object.freeze(['APPROVED', 'SCRIPT READY', 'ASSET READY', 'ANIMATION',
  'RENDERING', 'REVIEW', 'READY TO PUBLISH']);

/**
 * Platform caption limits used by the generator and by updateCaption().
 * Conservative values below each platform's published maximum; check the
 * platforms' help pages if they change.
 */
var CAPTION_LIMITS = Object.freeze({
  YOUTUBE: Object.freeze({ title: 100, text: 5000, hashtags: 15 }),
  INSTAGRAM: Object.freeze({ title: 150, text: 2200, hashtags: 30 }),
  TIKTOK: Object.freeze({ title: 150, text: 2200, hashtags: 10 }),
  FACEBOOK: Object.freeze({ title: 150, text: 5000, hashtags: 10 })
});

/** Handler functions installed by setupTriggers() (never other projects' triggers). */
var TRIGGER_HANDLERS = Object.freeze({ DAILY: 'runDailyJobs', WEEKLY: 'runWeeklyReport' });

/** Script Property that stores the date of the last daily-job run. */
var PROP_LAST_DAILY_RUN = 'SCIPLORA_LAST_DAILY_RUN';

/** Script Property that stores the week of the last weekly report email (Phase 4). */
var PROP_LAST_WEEKLY_REPORT = 'SCIPLORA_LAST_WEEKLY_REPORT';
