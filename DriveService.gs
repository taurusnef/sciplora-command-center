/**
 * DriveService.gs — Google Drive folder management.
 * -----------------------------------------------------------------------------
 * Phase 0: root folder SCIPLORA_COMMAND_CENTER.
 * Phase 2: per-episode folders (AUTO-01) and the Drive validator (AUTO-05).
 *
 * Nothing in this file ever deletes, trashes, moves or renames a Drive item.
 */

/**
 * Finds or creates the root Drive folder. Order: Script Property ID → single
 * existing folder with the configured name → new folder. Refuses to guess
 * when several folders share the name.
 * @return {{folder: Folder, created: boolean}}
 */
function ensureRootFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(CONFIG.PROP_ROOT_FOLDER_ID);
  if (id) {
    var stored;
    try {
      stored = DriveApp.getFolderById(id);
    } catch (e) {
      throw new Error('Cannot open root Drive folder (ID ' + id + '). Restore it from Drive trash, ' +
        'or clear Script Property ' + CONFIG.PROP_ROOT_FOLDER_ID + ' and run setupDatabase() again.');
    }
    if (stored.isTrashed()) {
      throw new Error('Root Drive folder ' + CONFIG.DRIVE_ROOT_NAME + ' is in the trash. Restore it, ' +
        'or clear Script Property ' + CONFIG.PROP_ROOT_FOLDER_ID + ' and run setupDatabase() again.');
    }
    return { folder: stored, created: false };
  }

  var matches = [];
  var it = DriveApp.getFoldersByName(CONFIG.DRIVE_ROOT_NAME);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) matches.push(f);
  }
  if (matches.length > 1) {
    throw new Error('Found ' + matches.length + ' Drive folders named ' + CONFIG.DRIVE_ROOT_NAME +
      '. Rename or remove the extras, or set Script Property ' + CONFIG.PROP_ROOT_FOLDER_ID +
      ' to the correct folder ID, then run setupDatabase() again.');
  }
  var folder = matches.length === 1 ? matches[0] : DriveApp.createFolder(CONFIG.DRIVE_ROOT_NAME);
  props.setProperty(CONFIG.PROP_ROOT_FOLDER_ID, folder.getId());
  return { folder: folder, created: matches.length === 0 };
}

/** @return {Folder|null} the root folder if configured and accessible. */
function getRootFolder_() {
  var id = PropertiesService.getScriptProperties().getProperty(CONFIG.PROP_ROOT_FOLDER_ID);
  if (!id) return null;
  try {
    var f = DriveApp.getFolderById(id);
    return f.isTrashed() ? null : f;
  } catch (e) {
    return null;
  }
}

/* ============================================================================
 * Phase 2 — episode folders (AUTO-01)
 * ==========================================================================*/

/**
 * Test hook: when set, episode folders are created inside this folder instead
 * of the real root. Only TestsPhase2.gs sets it (and always restores it).
 */
var DRIVE_ROOT_OVERRIDE_ = null;

/** Folder that holds the episode folders (the root folder). */
function episodesParentFolder_() {
  if (DRIVE_ROOT_OVERRIDE_) return DRIVE_ROOT_OVERRIDE_;
  var root = getRootFolder_();
  if (!root) {
    throw new ValidationError('The Drive root folder ' + CONFIG.DRIVE_ROOT_NAME +
      ' is not available. Run setupDatabase() from the Apps Script editor, then try again.');
  }
  return root;
}

/** "EP003" — the code every folder and file name of an episode starts with. */
function episodeCode_(episodeNumber) {
  var s = String(Math.floor(Number(episodeNumber) || 0));
  while (s.length < 3) s = '0' + s;
  return 'EP' + s;
}

/** "EP003_Kenapa Langit Biru" (characters Drive users find confusing are removed). */
function episodeFolderName_(ep) {
  var title = String(ep.title || '').replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 60);
  return episodeCode_(ep.episode_number) + (title ? '_' + title : '');
}

/** @return {string} Drive URL of a folder ID ('' for an empty ID). */
function folderUrl_(id) {
  return id ? 'https://drive.google.com/drive/folders/' + encodeURIComponent(id) : '';
}

/** @return {Folder|null} the folder, or null when missing, inaccessible or trashed. */
function openFolder_(id) {
  if (!id) return null;
  try {
    var f = DriveApp.getFolderById(String(id));
    return f.isTrashed() ? null : f;
  } catch (e) {
    return null;
  }
}

/** Child folders of parent whose name is exactly `name`, not trashed. */
function childFoldersNamed_(parent, name) {
  var out = [];
  var it = parent.getFoldersByName(name);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) out.push(f);
  }
  return out;
}

/** Child folders of parent that belong to the episode (named "EP003" or "EP003_…"). */
function findEpisodeFolders_(parent, code) {
  var out = [];
  var it = parent.getFolders();
  while (it.hasNext()) {
    var f = it.next();
    var n = f.getName();
    if (!f.isTrashed() && (n === code || n.indexOf(code + '_') === 0)) out.push(f);
  }
  return out;
}

/**
 * Finds or creates the episode folder and its 7 subfolders. Never creates a
 * duplicate: it reuses, in order, the stored drive_folder_id, then a single
 * existing folder named after the episode code (e.g. from a run that failed
 * before saving the ID), and only then creates a new folder. Missing
 * subfolders are added; existing ones are left untouched.
 * Must run inside withLock_ (callers hold the lock).
 * @param {Object} ep EPISODES record
 * @return {{folder: Folder, created: boolean, adopted: boolean, replacedId: string, subfoldersCreated: string[]}}
 */
function ensureEpisodeFolder_(ep) {
  var parent = episodesParentFolder_();
  var code = episodeCode_(ep.episode_number);
  var folder = openFolder_(ep.drive_folder_id);
  var created = false, adopted = false;
  var replacedId = (!folder && ep.drive_folder_id) ? String(ep.drive_folder_id) : '';

  if (!folder) {
    var matches = findEpisodeFolders_(parent, code);
    if (matches.length > 1) {
      throw new ValidationError('Found ' + matches.length + ' Drive folders for ' + code + ' in ' + parent.getName() +
        '. Keep one (rename or move the others), then try again.');
    }
    if (matches.length === 1) {
      folder = matches[0];
      adopted = true;
    } else {
      folder = parent.createFolder(episodeFolderName_(ep));
      created = true;
    }
  }

  var subfoldersCreated = [];
  CONFIG.EPISODE_SUBFOLDERS.forEach(function (name) {
    if (!childFoldersNamed_(folder, name).length) {
      folder.createFolder(name);
      subfoldersCreated.push(name);
    }
  });
  return { folder: folder, created: created, adopted: adopted, replacedId: replacedId, subfoldersCreated: subfoldersCreated };
}

/* ============================================================================
 * Phase 2 — Drive validator (AUTO-05). Read-only: never changes Drive.
 * ==========================================================================*/

var FILE_KIND_RULES_ = {
  video: { mime: /^video\//, ext: /\.(mp4|mov|m4v|webm)$/i },
  image: { mime: /^image\//, ext: /\.(png|jpe?g|webp)$/i },
  audio: { mime: /^audio\//, ext: /\.(mp3|wav|m4a|aac|ogg)$/i },
  document: { mime: /^(text\/|application\/(pdf|vnd\.google-apps\.document|vnd\.openxmlformats-officedocument\.wordprocessingml\.document))/, ext: /\.(txt|md|pdf|docx?)$/i }
};

/** @return {boolean} whether a file fits a folder kind (video, image, audio, document, any). */
function fileMatchesKind_(name, mimeType, kind) {
  if (kind === 'any') return true;
  var rule = FILE_KIND_RULES_[kind];
  return !!rule && (rule.mime.test(String(mimeType || '')) || rule.ext.test(String(name || '')));
}

/** Non-trashed files directly inside a folder. */
function listFiles_(folder) {
  var out = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) out.push({ id: f.getId(), name: f.getName(), mimeType: f.getMimeType(), url: f.getUrl() });
  }
  return out;
}

/**
 * Inspects an episode's Drive folder: folder present, subfolders present,
 * required files present (rendered video, cover), and file naming
 * (every file should start with the episode code, e.g. "EP003_").
 * @param {Object} ep EPISODES record
 * @return {{folderId, folderUrl, exists, code, subfolders: Object[], files: Object, issues: string[], warnings: string[]}}
 */
function inspectEpisodeFolder_(ep) {
  var code = episodeCode_(ep.episode_number);
  var report = { folderId: String(ep.drive_folder_id || ''), folderUrl: folderUrl_(ep.drive_folder_id), exists: false,
    code: code, subfolders: [], files: { video: null, cover: null }, issues: [], warnings: [] };
  if (!ep.drive_folder_id) {
    report.issues.push('No Drive folder yet. Approve the episode or use "Create Drive folder".');
    return report;
  }
  var folder = openFolder_(ep.drive_folder_id);
  if (!folder) {
    report.issues.push('The Drive folder cannot be opened (deleted, in the trash, or no access). Use "Create Drive folder" to repair it.');
    return report;
  }
  report.exists = true;
  var badNames = [];
  EPISODE_FOLDER_RULES.forEach(function (rule) {
    var subs = childFoldersNamed_(folder, rule.name);
    var info = { name: rule.name, label: rule.label, kind: rule.kind, required: rule.required, exists: subs.length > 0, fileCount: 0, matching: 0 };
    if (!subs.length) {
      (rule.required ? report.issues : report.warnings).push('Subfolder ' + rule.name + ' is missing.');
      report.subfolders.push(info);
      return;
    }
    var files = listFiles_(subs[0]);
    info.fileCount = files.length;
    var fitting = files.filter(function (f) { return fileMatchesKind_(f.name, f.mimeType, rule.kind); });
    info.matching = fitting.length;
    files.forEach(function (f) { if (f.name.indexOf(code + '_') !== 0) badNames.push(rule.name + '/' + f.name); });
    if (rule.kind === 'video' && fitting.length) report.files.video = fitting[0];
    if (rule.kind === 'image' && rule.name === '06_Cover' && fitting.length) report.files.cover = fitting[0];
    if (!fitting.length && rule.kind !== 'any') {
      var msg = 'No ' + rule.label.toLowerCase() + ' file (' + rule.kind + ') in ' + rule.name + '.';
      (rule.required ? report.issues : report.warnings).push(msg);
    }
    report.subfolders.push(info);
  });
  if (badNames.length) {
    report.warnings.push(badNames.length + ' file name(s) do not start with "' + code + '_": ' +
      badNames.slice(0, 5).join(', ') + (badNames.length > 5 ? ', …' : '') + '.');
  }
  return report;
}

/** Extracts a Drive file ID from a Drive/Docs URL, or '' when it is not a Drive link. */
function driveFileIdFromUrl_(url) {
  var s = String(url || '');
  if (!/^https:\/\/(drive|docs)\.google\.com\//i.test(s)) return '';
  var m = s.match(/\/d\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : '';
}

/**
 * Checks a link stored on a publication. Drive links are opened (exists,
 * not trashed). Other links cannot be checked without an extra OAuth scope,
 * so only their format is validated and `verified` is false.
 * @return {{ok: boolean, verified: boolean, message: string}}
 */
function checkLink_(url) {
  if (!url) return { ok: false, verified: false, message: 'empty' };
  if (!/^https?:\/\//i.test(String(url))) return { ok: false, verified: false, message: 'not an http(s) link' };
  var id = driveFileIdFromUrl_(url);
  if (!id) return { ok: true, verified: false, message: 'external link (format only, not opened)' };
  try {
    var f = DriveApp.getFileById(id);
    if (f.isTrashed()) return { ok: false, verified: true, message: 'Drive file is in the trash' };
    return { ok: true, verified: true, message: 'Drive file found: ' + f.getName() };
  } catch (e) {
    return { ok: false, verified: true, message: 'Drive file not found or no access' };
  }
}
