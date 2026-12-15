/**
 * NotificationService.gs — email via MailApp (Phase 2: daily reminder).
 * -----------------------------------------------------------------------------
 * Private helpers only; the jobs that send mail live in Scheduler.gs.
 * MailApp is free with a daily recipient quota (about 100/day on a consumer
 * account). The weekly report (AUTO-07) is in WeeklyReport.gs.
 *
 * Emails contain episode titles, platforms, times and checklist problems.
 * They never contain IDs of Script Properties, tokens or spreadsheet IDs.
 */

/**
 * Test hook: when set to a function(to, subject, html, text), it is called
 * instead of MailApp.sendEmail. Only TestsPhase2.gs sets it (and restores it).
 */
var MAIL_SENDER_OVERRIDE_ = null;

/** @return {string} SETTINGS.notification_email, else the script owner's address. */
function notificationRecipient_() {
  var configured = String(getSetting_('notification_email', '') || '').trim();
  if (configured) return configured;
  try {
    return Session.getEffectiveUser().getEmail() || '';
  } catch (e) {
    return '';
  }
}

/** Sends one email (HTML + plain-text alternative). */
function sendMail_(to, subject, html, text) {
  if (MAIL_SENDER_OVERRIDE_) return MAIL_SENDER_OVERRIDE_(to, subject, html, text);
  MailApp.sendEmail({ to: to, subject: subject, htmlBody: html, body: text, name: CONFIG.APP_NAME });
}

/** HTML-escapes text for email bodies. */
function escHtml_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** "17:00" from an ISO timestamp (stored in Jakarta time). */
function isoTime_(iso) {
  return String(iso || '').slice(11, 16);
}

/** Dashboard URL when the web app is deployed, else ''. */
function webAppUrl_() {
  try {
    var svc = ScriptApp.getService();
    return (svc && svc.getUrl()) || '';
  } catch (e) {
    return '';
  }
}

/**
 * Builds the daily reminder email.
 * @param {Object} result dailyReminder_ result (date, overdue, overdueTotal)
 * @param {Object[]} items today's publications with issues/warnings
 * @return {{subject: string, html: string, text: string}}
 */
function buildDailyReminderEmail_(result, items) {
  var brand = String(getSetting_('brand_name', 'SciPlora'));
  var blocked = items.filter(function (i) { return i.issues.length; }).length;
  var subject = '[' + brand + '] ' + items.length + ' publication(s) today, ' + result.date +
    (blocked ? ' — ' + blocked + ' need attention' : ' — all set');
  var url = webAppUrl_();

  var row = function (i) {
    var notes = i.issues.map(function (x) { return '<li style="color:#B42318">' + escHtml_(x) + '</li>'; })
      .concat(i.warnings.map(function (x) { return '<li style="color:#5F7372">' + escHtml_(x) + '</li>'; })).join('');
    return '<tr><td style="padding:10px;border-bottom:1px solid #E4F2F2;white-space:nowrap;vertical-align:top"><b>' + escHtml_(isoTime_(i.scheduled_at)) + '</b> WIB</td>' +
      '<td style="padding:10px;border-bottom:1px solid #E4F2F2;vertical-align:top"><b>' + escHtml_(i.label) + '</b> · ' + escHtml_(i.status) +
      '<br>#' + escHtml_(i.episode_number) + ' ' + escHtml_(i.title) +
      (notes ? '<ul style="margin:6px 0 0;padding-left:18px">' + notes + '</ul>' : '<div style="color:#2E7D5B;margin-top:4px">Ready: caption and video present.</div>') + '</td></tr>';
  };

  var html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#344746;max-width:640px">' +
    '<h2 style="color:#405B5B;margin:0 0 4px">Today\'s publishing — ' + escHtml_(result.date) + '</h2>' +
    '<p style="margin:0 0 16px;color:#5F7372">Publish each video with the platform\'s own app or scheduler, then mark it as published on the dashboard.</p>' +
    '<table style="border-collapse:collapse;width:100%;font-size:14px">' + items.map(row).join('') + '</table>' +
    (result.overdueTotal ? '<h3 style="color:#405B5B;margin:20px 0 6px">Overdue (' + result.overdueTotal + ')</h3><ul style="padding-left:18px;margin:0">' +
      result.overdue.map(function (o) {
        return '<li>' + escHtml_(String(o.scheduled_at).slice(0, 16).replace('T', ' ')) + ' · ' + escHtml_(o.label) + ' · #' + escHtml_(o.episode_number) + ' ' + escHtml_(o.title) + ' (' + escHtml_(o.status) + ')</li>';
      }).join('') + '</ul>' : '') +
    (url ? '<p style="margin-top:20px"><a href="' + escHtml_(url) + '" style="background:#D7A11A;color:#263534;padding:10px 16px;border-radius:20px;text-decoration:none;font-weight:bold">Open dashboard</a></p>' : '') +
    '<p style="color:#5F7372;font-size:12px;margin-top:20px">Sent by ' + escHtml_(CONFIG.APP_NAME) + '. Each publication is announced once. Turn reminders off in Settings → Automation.</p></div>';

  var text = 'Today\'s publishing — ' + result.date + '\n\n' + items.map(function (i) {
    return isoTime_(i.scheduled_at) + ' WIB  ' + i.label + ' (' + i.status + ')  #' + i.episode_number + ' ' + i.title +
      i.issues.map(function (x) { return '\n   ! ' + x; }).join('') + i.warnings.map(function (x) { return '\n   - ' + x; }).join('');
  }).join('\n\n') +
    (result.overdueTotal ? '\n\nOverdue (' + result.overdueTotal + '):\n' + result.overdue.map(function (o) {
      return '  ' + String(o.scheduled_at).slice(0, 16).replace('T', ' ') + '  ' + o.label + '  #' + o.episode_number + ' ' + o.title;
    }).join('\n') : '') + (url ? '\n\nDashboard: ' + url : '');
  return { subject: subject, html: html, text: text };
}
