/**
 * ProductionService.gs — production checklist API (Phase 1).
 * -----------------------------------------------------------------------------
 * Public: getProductionData, getProductionChecklist, updateProductionChecklist.
 *
 * One PRODUCTION row per episode (unique episode_id, enforced by SCHEMA).
 * The row is created the first time a checklist step is saved, so episodes
 * without a row simply show every step as PENDING.
 *
 * completion_percentage = DONE steps / 7 × 100 (rounded). IN_PROGRESS counts
 * as not done.
 *
 * Phase 2 (AUTO-03, production monitor): after each checklist save the
 * episode status moves forward to what the checklist supports (see
 * derivedProductionStatus_). It never moves backwards, never leaves the
 * production band (APPROVED … READY TO PUBLISH), and never touches IDEA,
 * ON HOLD, REJECTED or PUBLISHED episodes. Setting production_auto_status =
 * false turns it off.
 */

/**
 * Production overview for every episode.
 * @return data: { steps, items: [{episode, checklist, completion, assetCount}], statusCounts }
 */
function getProductionData() {
  return apiCall_('getProductionData', function () {
    var production = {};
    dbFindAll_('PRODUCTION').forEach(function (p) { production[p.episode_id] = p; });
    var assets = {};
    dbFindAll_('ASSETS').forEach(function (a) { assets[a.episode_id] = (assets[a.episode_id] || 0) + 1; });

    var statusCounts = {};
    ENUMS.EPISODE_STATUS.forEach(function (s) { statusCounts[s] = 0; });

    var items = dbFindAll_('EPISODES').map(function (ep) {
      if (statusCounts.hasOwnProperty(ep.status)) statusCounts[ep.status]++;
      var checklist = checklistFor_(ep.episode_id, production[ep.episode_id]);
      return {
        episode: {
          episode_id: ep.episode_id, episode_number: ep.episode_number,
          title: ep.title, status: ep.status, category: ep.category
        },
        checklist: checklist,
        completion: checklist.completion_percentage,
        assetCount: assets[ep.episode_id] || 0
      };
    });
    items.sort(function (a, b) { return (Number(b.episode.episode_number) || 0) - (Number(a.episode.episode_number) || 0); });
    return { steps: PRODUCTION_STEPS, items: items, statusCounts: statusCounts };
  });
}

/**
 * Checklist for one episode (defaults when no PRODUCTION row exists yet).
 * @param {string} episodeId
 */
function getProductionChecklist(episodeId) {
  return apiCall_('getProductionChecklist', function () {
    var key = requireId_(episodeId, 'episode_id');
    if (!dbFindById_('EPISODES', key)) throw new ValidationError('Episode "' + key + '" not found.');
    var rec = dbFindAll_('PRODUCTION', { episode_id: key })[0];
    return checklistFor_(key, rec);
  });
}

/**
 * Saves checklist steps for an episode and recalculates completion.
 * @param {string} episodeId
 * @param {Object} data step fields, e.g. { script_status: 'DONE' }
 */
function updateProductionChecklist(episodeId, data) {
  return apiCall_('updateProductionChecklist', function () {
    var key = requireId_(episodeId, 'episode_id');
    var fields = PRODUCTION_STEPS.map(function (s) { return s.field; });
    var patch = pickFields_(data, fields);
    if (!Object.keys(patch).length) throw new ValidationError('No checklist steps to update.');

    var result = withLock_(function () {
      var ep = dbFindById_('EPISODES', key);
      if (!ep) throw new ValidationError('Episode "' + key + '" not found.');
      var existing = dbFindAll_('PRODUCTION', { episode_id: key })[0];
      var merged = existing ? shallowCopy_(existing) : { episode_id: key };
      fields.forEach(function (f) {
        if (patch.hasOwnProperty(f)) merged[f] = patch[f];
        if (isEmpty_(merged[f])) merged[f] = 'PENDING';
      });
      // Validate step values before computing completion (normalizes case too).
      var normalized = normalizeRecord_('PRODUCTION', merged);
      normalized.completion_percentage = computeCompletion_(normalized);
      var saved = existing
        ? dbUpdate_('PRODUCTION', existing.production_id, normalized)
        : dbInsert_('PRODUCTION', normalized);
      var statusChange = applyProductionMonitor_(ep, saved);
      return { episode: ep, before: existing, saved: saved, statusChange: statusChange };
    });

    var changes = fields.filter(function (f) {
      return !result.before || result.before[f] !== result.saved[f];
    }).map(function (f) { return f.replace('_status', '') + '=' + result.saved[f]; });
    logActivity_('updateProductionChecklist', 'PRODUCTION', result.saved.production_id,
      'Episode #' + result.episode.episode_number + ': ' + (changes.join(', ') || 'no change') +
      ' (' + result.saved.completion_percentage + '%).', 'SUCCESS');
    var out = checklistFor_(key, result.saved);
    out.statusChange = result.statusChange;
    var msg = 'Checklist saved (' + result.saved.completion_percentage + '%).';
    if (result.statusChange) {
      logActivity_('productionMonitor', 'EPISODE', key, 'Episode #' + result.episode.episode_number + ' status ' +
        result.statusChange.from + ' → ' + result.statusChange.to + ' (from checklist).', 'SUCCESS');
      msg += ' Status → ' + result.statusChange.to + '.';
    }
    return respond_(out, msg);
  });
}

/* ============================== Helpers ============================== */

/** @return {number} 0–100, share of steps marked DONE. */
function computeCompletion_(rec) {
  var done = PRODUCTION_STEPS.filter(function (s) { return rec[s.field] === 'DONE'; }).length;
  return Math.round(done / PRODUCTION_STEPS.length * 100);
}

/** Checklist object for the UI; fills defaults when rec is missing. */
function checklistFor_(episodeId, rec) {
  var out = { production_id: rec ? rec.production_id : '', episode_id: episodeId, exists: !!rec, updated_at: rec ? rec.updated_at : '' };
  PRODUCTION_STEPS.forEach(function (s) { out[s.field] = (rec && rec[s.field]) || 'PENDING'; });
  out.completion_percentage = computeCompletion_(out);
  return out;
}

/* ============================== Phase 2 ============================== */

/**
 * Creates the PRODUCTION row (all steps PENDING) when the episode has none.
 * Used by approveEpisode (AUTO-01). Callers hold the lock.
 * @return {{record: Object, created: boolean}}
 */
function ensureProductionRecord_(episodeId) {
  var existing = dbFindAll_('PRODUCTION', { episode_id: episodeId })[0];
  if (existing) return { record: existing, created: false };
  var rec = { episode_id: episodeId, completion_percentage: 0 };
  PRODUCTION_STEPS.forEach(function (st) { rec[st.field] = 'PENDING'; });
  return { record: dbInsert_('PRODUCTION', rec), created: true };
}

/**
 * The furthest episode status the checklist supports:
 *   all 7 steps DONE                          → READY TO PUBLISH
 *   render DONE                               → REVIEW
 *   animation DONE and render started         → RENDERING
 *   script + voice-over + assets DONE, animation started → ANIMATION
 *   script + voice-over + assets DONE         → ASSET READY
 *   script DONE                               → SCRIPT READY
 *   otherwise                                 → APPROVED
 * ("started" = IN_PROGRESS or DONE.)
 */
function derivedProductionStatus_(rec) {
  var done = function (f) { return rec[f] === 'DONE'; };
  var started = function (f) { return rec[f] === 'DONE' || rec[f] === 'IN_PROGRESS'; };
  if (PRODUCTION_STEPS.every(function (st) { return done(st.field); })) return 'READY TO PUBLISH';
  if (done('render_status')) return 'REVIEW';
  if (done('animation_status') && started('render_status')) return 'RENDERING';
  var prepared = done('script_status') && done('voiceover_status') && done('assets_status');
  if (prepared && started('animation_status')) return 'ANIMATION';
  if (prepared) return 'ASSET READY';
  if (done('script_status')) return 'SCRIPT READY';
  return 'APPROVED';
}

/**
 * AUTO-03: moves the episode status forward when the checklist allows it.
 * Callers hold the lock.
 * @return {{from: string, to: string}|null} the change made, or null
 */
function applyProductionMonitor_(ep, checklist) {
  if (String(getSetting_('production_auto_status', 'true')) !== 'true') return null;
  var band = PRODUCTION_STATUS_BAND;
  var current = band.indexOf(ep.status);
  if (current === -1) return null;
  var target = derivedProductionStatus_(checklist);
  if (band.indexOf(target) <= current) return null;
  dbUpdate_('EPISODES', ep.episode_id, { status: target });
  return { from: ep.status, to: target };
}
