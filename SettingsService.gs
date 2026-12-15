/**
 * SettingsService.gs — read and update SETTINGS from the dashboard (Phase 1).
 * -----------------------------------------------------------------------------
 * Public: getSettings, updateSetting.
 *
 * Only keys that already exist in SETTINGS can be changed. New keys come
 * from DEFAULT_SETTINGS via setupDatabase(). System keys (SETTINGS_UI.READ_ONLY)
 * are shown but cannot be edited here. Every key has a validator below; a key
 * without one is treated as plain text up to 500 characters.
 */

var HEX_COLOR_RE_ = /^#[0-9A-Fa-f]{6}$/;
var EMAIL_RE_ = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Validators: each takes the raw input and returns the value to store, or
 * throws a ValidationError. `type` tells the UI which input control to draw.
 * Built lazily (not at file load) so it never depends on the order in which
 * Apps Script loads Config.gs and this file.
 */
var SETTING_RULES_CACHE_ = null;
function getSettingRules_() {
  if (SETTING_RULES_CACHE_) return SETTING_RULES_CACHE_;
  SETTING_RULES_CACHE_ = {
  brand_name: { type: 'text', fn: function (v) { return textRule_(v, 1, 60); } },
  brand_tagline: { type: 'text', fn: function (v) { return textRule_(v, 0, 120); } },
  brand_mascot: { type: 'text', fn: function (v) { return textRule_(v, 1, 60); } },
  brand_language: { type: 'select', options: ['id', 'en'], fn: function (v) { return choiceRule_(v, ['id', 'en']); } },
  brand_audience: { type: 'text', fn: function (v) { return textRule_(v, 0, 200); } },
  brand_colors: { type: 'colors', fn: colorsRule_ },
  video_format: { type: 'text', fn: function (v) { return textRule_(v, 0, 50); } },
  publishing_target_per_week: { type: 'number', min: 1, max: 21, fn: function (v) { return intRule_(v, 1, 21); } },
  publishing_days: { type: 'multi', options: WEEKDAYS, fn: function (v) { return listRule_(v, WEEKDAYS, 0); } },
  publishing_time: { type: 'time', fn: timeRule_ },
  daily_job_hour: { type: 'number', min: 0, max: 23, fn: function (v) { return intRule_(v, 0, 23); } },
  weekly_report_hour: { type: 'number', min: 0, max: 23, fn: function (v) { return intRule_(v, 0, 23); } },
  notification_email: { type: 'email', fn: emailRule_ },
  hashtags_default: { type: 'hashtags', fn: hashtagRule_ },
  hashtags_youtube: { type: 'hashtags', fn: hashtagRule_ },
  hashtags_instagram: { type: 'hashtags', fn: hashtagRule_ },
  hashtags_tiktok: { type: 'hashtags', fn: hashtagRule_ },
  hashtags_facebook: { type: 'hashtags', fn: hashtagRule_ },
  cta_default: { type: 'textarea', fn: function (v) { return textRule_(v, 0, 300); } },
  platforms_enabled: { type: 'multi', options: ENUMS.PLATFORM, fn: function (v) { return listRule_(v, ENUMS.PLATFORM, 1); } },
  production_auto_status: { type: 'select', options: ['true', 'false'], fn: function (v) { return choiceRule_(String(v), ['true', 'false']); } }
  };
  return SETTING_RULES_CACHE_;
}

/* ============================== Public API ============================== */

/**
 * All settings grouped for display.
 * @return data: { groups: [{id, label, items: [{key, value, description, type, options, readOnly, updated_at}]}] }
 */
function getSettings() {
  return apiCall_('getSettings', function () {
    var all = {};
    dbFindAll_('SETTINGS').forEach(function (s) { all[s.setting_key] = s; });
    var placed = {};
    var groups = SETTINGS_UI.GROUPS.map(function (g) {
      var items = g.keys.filter(function (k) { return all[k]; }).map(function (k) {
        placed[k] = true;
        return settingView_(all[k]);
      });
      return { id: g.id, label: g.label, items: items };
    });
    // Keys not mapped to a group (e.g. added by hand) go into "general".
    var general = groups.filter(function (g) { return g.id === 'general'; })[0];
    Object.keys(all).sort().forEach(function (k) {
      if (!placed[k]) general.items.push(settingView_(all[k]));
    });
    return { groups: groups };
  });
}

/**
 * Updates one existing, editable setting after validation.
 * @param {string} key   setting_key
 * @param {*} value      string, number or array (for list settings)
 */
function updateSetting(key, value) {
  return apiCall_('updateSetting', function () {
    var k = requireId_(key, 'setting_key');
    if (SETTINGS_UI.READ_ONLY.indexOf(k) !== -1) throw new ValidationError('"' + k + '" is managed by the system and cannot be edited.');
    var existing = dbFindById_('SETTINGS', k);
    if (!existing) throw new ValidationError('Unknown setting "' + k + '".');
    var rule = getSettingRules_()[k];
    var stored = rule ? rule.fn(value) : textRule_(value, 0, 500);
    var saved = setSetting_(k, stored);
    logActivity_('updateSetting', 'SETTING', k, 'Setting "' + k + '" updated.', 'SUCCESS');
    var msg = 'Setting saved.';
    // Phase 2: a new reminder hour moves the installed daily trigger with it.
    if (k === 'daily_job_hour' && reinstallDailyTriggerIfPresent_()) msg += ' Daily reminder trigger moved to ' + pad2_(Number(stored)) + ':00.';
    if (k === 'weekly_report_hour' && reinstallWeeklyTriggerIfPresent_()) msg += ' Weekly report trigger moved to Monday ' + pad2_(Number(stored)) + ':00.';
    return respond_(settingView_(saved), msg);
  });
}

/* ============================== Helpers ============================== */

function settingView_(rec) {
  var rule = getSettingRules_()[rec.setting_key];
  var value = rec.setting_value;
  if (/^[\[{]/.test(String(value))) {
    try { value = JSON.parse(value); } catch (e) { /* show raw */ }
  }
  return {
    key: rec.setting_key,
    value: value,
    description: rec.description,
    category: rec.category,
    type: rule ? rule.type : 'text',
    options: rule && rule.options ? rule.options : null,
    min: rule && rule.min !== undefined ? rule.min : null,
    max: rule && rule.max !== undefined ? rule.max : null,
    readOnly: SETTINGS_UI.READ_ONLY.indexOf(rec.setting_key) !== -1,
    updated_at: rec.updated_at
  };
}

function textRule_(v, min, max) {
  if (v === null || v === undefined) v = '';
  if (typeof v === 'object') throw new ValidationError('Value must be text.');
  var s = String(v).trim();
  if (s.length < min) throw new ValidationError(min === 1 ? 'This field cannot be empty.' : 'Value is too short.');
  if (s.length > max) throw new ValidationError('Value must be at most ' + max + ' characters.');
  return s;
}

function choiceRule_(v, options) {
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (options.indexOf(s) === -1) throw new ValidationError('Value must be one of: ' + options.join(', ') + '.');
  return s;
}

function intRule_(v, min, max) {
  var n = Number(String(v).trim());
  if (String(v).trim() === '' || !isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
    throw new ValidationError('Value must be a whole number from ' + min + ' to ' + max + '.');
  }
  return String(n);
}

function timeRule_(v) {
  var s = String(v === null || v === undefined ? '' : v).trim();
  var m = s.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) throw new ValidationError('Time must be HH:mm (24-hour), e.g. 17:00.');
  return (m[1].length === 1 ? '0' + m[1] : m[1]) + ':' + m[2];
}

function emailRule_(v) {
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (s && !EMAIL_RE_.test(s)) throw new ValidationError('Enter a valid email address, or leave it empty to use the script owner.');
  if (s.length > 254) throw new ValidationError('Email address is too long.');
  return s;
}

/** Hashtags: space-separated tokens, each "#word", max 30 tags / 500 chars. */
function hashtagRule_(v) {
  var s = textRule_(v, 0, 500);
  if (!s) return '';
  var tags = s.split(/\s+/);
  var bad = tags.filter(function (t) { return !/^#[^\s#]{1,100}$/.test(t); });
  if (bad.length) throw new ValidationError('Each hashtag must start with # and contain no spaces (problem: ' + bad.slice(0, 3).join(' ') + ').');
  if (tags.length > 30) throw new ValidationError('Use at most 30 hashtags.');
  var seen = {};
  return tags.filter(function (t) { var k = t.toLowerCase(); if (seen[k]) return false; seen[k] = true; return true; }).join(' ');
}

/** List of allowed values; accepts an array or a JSON array string. */
function listRule_(v, allowed, minCount) {
  var list = v;
  if (typeof v === 'string') {
    try { list = JSON.parse(v); } catch (e) { list = v.split(','); }
  }
  if (!Array.isArray(list)) throw new ValidationError('Value must be a list.');
  var out = [];
  list.forEach(function (x) {
    var s = String(x).trim().toUpperCase();
    if (!s) return;
    if (allowed.indexOf(s) === -1) throw new ValidationError('"' + s + '" is not allowed. Choose from: ' + allowed.join(', ') + '.');
    if (out.indexOf(s) === -1) out.push(s);
  });
  if (out.length < minCount) throw new ValidationError('Select at least ' + minCount + ' option(s).');
  // Keep canonical order.
  return allowed.filter(function (a) { return out.indexOf(a) !== -1; });
}

function colorsRule_(v) {
  var list = v;
  if (typeof v === 'string') {
    try { list = JSON.parse(v); } catch (e) { list = v.split(','); }
  }
  if (!Array.isArray(list) || !list.length || list.length > 10) throw new ValidationError('Provide 1 to 10 colors.');
  return list.map(function (c) {
    var s = String(c).trim();
    if (!HEX_COLOR_RE_.test(s)) throw new ValidationError('"' + s + '" is not a color in #RRGGBB format.');
    return s.toUpperCase();
  });
}
