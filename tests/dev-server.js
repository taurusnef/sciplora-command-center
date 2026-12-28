#!/usr/bin/env node
/**
 * dev-server.js — local preview of the dashboard WITHOUT Google.
 *
 *   node tests/dev-server.js            # mock database + demo data (port 8765)
 *   node tests/dev-server.js --empty    # mock database, no rows (empty states)
 *   node tests/dev-server.js --no-setup # setupDatabase never ran (boot error)
 *   node tests/dev-server.js --no-token # Threads card before its setup
 *   node tests/dev-server.js --port=9000
 *
 * How it works: the real *.gs files run in a Node VM against tests/gas-mock.js.
 * GET / returns doGet() output (Index + Styles + Scripts) with a small shim
 * that implements google.script.run by POSTing to /api/<function>. Only public
 * functions (no trailing "_") can be called, as in Apps Script, and return
 * values are JSON round-tripped like google.script.run serialization.
 *
 * DEMO DATA IS FAKE and exists only in memory for UI testing. It is never
 * written to Google Sheets.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createGasMocks } = require('./gas-mock');

const ROOT = path.resolve(__dirname, '..');
const portArg = process.argv.find((a) => a.startsWith('--port='));
const PORT = Number(portArg ? portArg.slice(7) : process.env.PORT) || 8765;
const args = process.argv.slice(2);
const MODE = args.includes('--no-setup') ? 'no-setup' : args.includes('--empty') ? 'empty' : 'demo';

const mocks = createGasMocks();
const g = vm.createContext({ ...mocks.globals, console });
mocks.bindContext(g, ROOT);
for (const f of fs.readdirSync(ROOT).filter((x) => x.endsWith('.gs')).sort()) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), g, { filename: f });
}

function must(res, label) {
  if (!res || !res.success) throw new Error(label + ': ' + (res && res.message));
  return res.data;
}
const iso = (days, hhmm) => g.toDateKey_(new Date(Date.now() + days * 86400000)) + 'T' + hhmm + ':00+07:00';

if (MODE !== 'no-setup') must(g.setupDatabase(), 'setup');
if (MODE === 'demo') {
  const eps = [
    ['Kenapa Langit Berwarna Biru?', 'Alam', 'Cahaya', 'PUBLISHED'],
    ['Bagaimana Pelangi Terbentuk?', 'Alam', 'Cahaya', 'READY TO PUBLISH'],
    ['Mengapa Es Mencair?', 'Fisika', 'Wujud benda', 'RENDERING'],
    ['Kenapa Kucing Mendengkur?', 'Hewan', 'Suara', 'ANIMATION'],
    ['Dari Mana Datangnya Hujan?', 'Alam', 'Siklus air', 'SCRIPT READY'],
    ['Kenapa Kita Perlu Tidur?', 'Tubuh', 'Kesehatan', 'APPROVED'],
    ['Bagaimana Lebah Membuat Madu?', 'Hewan', 'Serangga', 'IDEA'],
    ['Mengapa Bulan Berubah Bentuk?', 'Antariksa', 'Bulan', 'ON HOLD']
  ].map(([title, category, topic, status], i) => must(g.createEpisode({
    title, category, topic, status,
    hook: 'Phoebe bertanya: "' + title + '"',
    description: 'Episode demo #' + (i + 1) + ' (data contoh lokal).',
    story_summary: 'Phoebe menjelajah dan menemukan jawabannya bersama teman-teman.'
  }), 'episode'));
  const steps = ['script_status', 'voiceover_status', 'assets_status', 'animation_status', 'cover_status', 'render_status', 'review_status'];
  const done = [7, 7, 5, 4, 1, 0];
  done.forEach((n, i) => {
    const patch = {};
    steps.forEach((s, k) => { patch[s] = k < n ? 'DONE' : k === n ? 'IN_PROGRESS' : 'PENDING'; });
    must(g.updateProductionChecklist(eps[i].episode_id, patch), 'checklist');
  });
  // Publications for the first two episodes.
  must(g.createPublicationsForEpisode(eps[0].episode_id), 'pubs');
  must(g.createPublicationsForEpisode(eps[1].episode_id), 'pubs');
  const pubs = must(g.getPublishingData(), 'pd').publications;
  const find = (ep, p) => pubs.find((x) => x.episode_id === ep.episode_id && x.platform === p).publication_id;
  // Phase 3: realistic-looking (fake) post URLs so the post ID is parsed.
  const demoUrls = { YOUTUBE: 'https://www.youtube.com/shorts/DemoAbc1234', INSTAGRAM: 'https://www.instagram.com/reel/DemoReel123/', TIKTOK: 'https://www.tiktok.com/@sciplora/video/7300000000000000001' };
  ['YOUTUBE', 'INSTAGRAM', 'TIKTOK'].forEach((p) => must(g.markAsPublished(find(eps[0], p), demoUrls[p]), 'pub'));
  must(g.markPublicationFailed(find(eps[0], 'FACEBOOK'), 'Upload ditolak: video lebih dari 90 detik (data contoh).'), 'fail');
  must(g.updatePublication(find(eps[1], 'YOUTUBE'), { status: 'SCHEDULED', scheduled_at: iso(1, '17:00'), caption: 'Pelangi muncul setelah hujan! 🌈 Yuk cari tahu bersama Phoebe.', hashtags: '#SciPlora #Shorts' }), 'sched');
  must(g.updatePublication(find(eps[1], 'TIKTOK'), { status: 'SCHEDULED', scheduled_at: iso(1, '18:00') }), 'sched');
  must(g.updatePublication(find(eps[1], 'INSTAGRAM'), { status: 'READY', scheduled_at: iso(3, '17:00') }), 'ready');
  // Phase 2: Drive folders for the approved episodes (mock Drive), files for #2,
  // generated caption drafts, and a Facebook post due today for the reminder.
  eps.slice(0, 6).forEach((e) => must(g.createEpisodeFolder(e.episode_id), 'folder'));
  const f2 = g.DriveApp.getFolderById(g.dbFindById_('EPISODES', eps[1].episode_id).drive_folder_id);
  const sub = (name) => f2.getFoldersByName(name).next();
  sub('05_Render').createFile('EP002_pelangi_final.mp4', 'demo', 'video/mp4');
  sub('06_Cover').createFile('EP002_cover.png', 'demo', 'image/png');
  sub('01_Script').createFile('naskah pelangi.txt', 'demo', 'text/plain');
  must(g.generateCaptions(eps[1].episode_id), 'captions');
  must(g.generateCaptions(eps[2].episode_id), 'captions');
  must(g.updatePublication(find(eps[1], 'FACEBOOK'), { status: 'READY', scheduled_at: iso(0, '23:30') }), 'today');
  // A SCHEDULE entry that has no platform record yet (shown dotted on the calendar).
  g.dbInsert_('SCHEDULE', { episode_id: eps[2].episode_id, platform: 'YOUTUBE', scheduled_at: iso(5, '17:00'), status: 'PENDING' });
  // Analytics snapshots (fake, local only).
  // Older snapshots so the weekly trend has differences to show.
  [[-22, 300, 380, 700], [-15, 900, 610, 1500], [-8, 1400, 820, 2200]].forEach(([d, yt, ig, tt]) => {
    g.dbInsert_('ANALYTICS', { episode_id: eps[0].episode_id, platform: 'YOUTUBE', recorded_at: iso(d, '09:00'), views: yt, likes: Math.round(yt * 0.07), comments: Math.round(yt * 0.008), shares: Math.round(yt * 0.01), followers: 3 });
    g.dbInsert_('ANALYTICS', { episode_id: eps[0].episode_id, platform: 'INSTAGRAM', recorded_at: iso(d, '09:00'), views: ig, likes: Math.round(ig * 0.09), comments: 3, shares: 5, followers: 2 });
    g.dbInsert_('ANALYTICS', { episode_id: eps[0].episode_id, platform: 'TIKTOK', recorded_at: iso(d, '09:00'), views: tt, likes: Math.round(tt * 0.09), comments: 12 });
  });
  g.dbInsert_('ANALYTICS', { episode_id: eps[0].episode_id, platform: 'YOUTUBE', recorded_at: iso(-1, '09:00'), views: 1840, likes: 132, comments: 14, shares: 21, followers: 9 });
  g.dbInsert_('ANALYTICS', { episode_id: eps[0].episode_id, platform: 'INSTAGRAM', recorded_at: iso(-1, '09:00'), views: 960, likes: 88, comments: 6, shares: 12, followers: 4 });
  g.dbInsert_('ANALYTICS', { episode_id: eps[0].episode_id, platform: 'TIKTOK', recorded_at: iso(-1, '09:00'), views: 2710, likes: 240, comments: 31 });
}

if (MODE !== 'no-setup') {
  // Demo: one title matches a planned episode, the other does not. Empty: 25 Shorts for a first import.
  const demoShorts = MODE === 'demo'
    ? [['DemoNew0001', 'Bagaimana Pelangi Terbentuk? 🌈 | SciPlora', '2026-12-01T03:00:00Z'], ['DemoNew0002', 'Kenapa Cicak Bisa Merayap? 🦎 | SciPlora #shorts', '2026-12-03T03:00:00Z']]
    : Array.from({ length: 25 }, (_, i) => ['DemoShort' + String(i + 1).padStart(2, '0'), 'Contoh Short ' + (i + 1) + ' 🌈 | SciPlora', '2026-11-' + String(i + 1).padStart(2, '0') + 'T03:00:00Z']);
  // Fake YouTube for the Sync dialog. Nothing is sent to Google.
  g.YT_CLIENT_OVERRIDE_ = {
    channels: () => ({ items: [{ id: 'UC_demo', snippet: { title: 'SciPlora (demo)', customUrl: '@sciplora-demo' } }] }),
    publicChannel: (f) => ({ items: /^@nobody$/i.test(f.forHandle || '') ? [] : [{ id: 'UC_demo', snippet: { title: 'SciPlora! (demo)', customUrl: '@sciplora' } }] }),
    uploads: () => ({ items: demoShorts.map((s) => ({ contentDetails: { videoId: s[0] } })) }),
    videos: (ids) => ({ items: ids.map((id) => {
      const s = demoShorts.find((x) => x[0] === id) || [id, 'Demo', '2026-11-20T03:00:00Z'];
      return { id, snippet: { channelId: 'UC_demo', title: s[1], description: 'Deskripsi demo', publishedAt: s[2] },
        contentDetails: { duration: 'PT45S' }, status: { privacyStatus: 'public' }, statistics: { viewCount: '2015', likeCount: '141' } };
    }) }),
    report: (p) => ({ columnHeaders: ['video', 'shares', 'estimatedMinutesWatched', 'averageViewPercentage', 'subscribersGained'].map((name) => ({ name })),
      rows: p.filters.slice(7).split(',').map((id) => [id, 23, 540, 68.4, 10]) })
  };
}

if (MODE !== 'no-setup') {
  // Fake upload connection: "Allow uploads" succeeds at once when its link is opened. Nothing is sent to Google.
  const reply = (code, body, headers) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body), getHeaders: () => headers || {} });
  const sp = g.PropertiesService.getScriptProperties();
  if (!args.includes('--no-client')) { sp.setProperty('SCIPLORA_YT_CLIENT_ID', 'demo'); sp.setProperty('SCIPLORA_YT_CLIENT_SECRET', 'demo'); }
  const up = { got: 0, size: 0, meta: null, done: 0 };
  g.YT_HTTP_OVERRIDE_ = (url, opts) => {
    if (/thumbnails/.test(url)) return reply(200, { items: [{}] });
    if (/\/videos\?part/.test(url)) return reply(200, { items: up.done ? [{ id: 'DemoUpload1', status: { privacyStatus: 'private', uploadStatus: 'uploaded' }, processingDetails: { processingStatus: 'succeeded' } }] : [] });
    if (/uploadType=resumable/.test(url) && /publishAt/.test(opts.payload)) {
      Object.assign(up, { got: 0, meta: JSON.parse(opts.payload), size: Number(opts.headers['X-Upload-Content-Length']) });
      return reply(200, {}, { Location: 'https://demo.invalid/parts' });
    }
    if (/demo\.invalid\/parts/.test(url)) {
      const m = opts.headers['Content-Range'].match(/-(\d+)\//);
      if (m) up.got = Number(m[1]) + 1;
      if (up.got < up.size) return reply(308, {}, up.got ? { Range: 'bytes=0-' + (up.got - 1) } : {});
      up.done++;
      return reply(200, { id: 'DemoUpload1', status: { privacyStatus: 'private', publishAt: up.meta.status.publishAt } });
    }
    if (/oauth2/.test(url)) return reply(200, { access_token: 'demo', refresh_token: 'demo', scope: 'youtube.upload' });
    if (/channels/.test(url)) return reply(200, { items: [{ id: 'UC_demo', snippet: { title: 'SciPlora! (demo)' } }] });
    if (/uploadType/.test(url)) return reply(200, {}, { Location: 'https://demo.invalid/session' });
    return reply(200, { id: 'DemoUpload1' });
  };
}

if (MODE !== 'no-setup') {
  // Fake Threads. Nothing is posted.
  if (!args.includes('--no-token')) g.PropertiesService.getScriptProperties().setProperty('SCIPLORA_THREADS_TOKEN', 'demo');
  g.THREADS_HTTP_OVERRIDE_ = (url) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(
    /refresh_access/.test(url) ? { access_token: 'demo', expires_in: 5184000 } : /me\?/.test(url) ? { id: '1', username: 'sciplora_demo' }
      : /fields=status/.test(url) ? { status: 'FINISHED' } : /permalink/.test(url) ? { permalink: 'https://www.threads.com/@sciplora_demo/post/DEMO' } : { id: '123' }) });
}

const SHIM = `<script>
/* Local dev shim: emulates google.script.run over HTTP. Not used in Apps Script. */
window.google = { script: { run: (function () {
  function builder(ok, fail) {
    return new Proxy({}, { get: function (_, name) {
      if (name === 'withSuccessHandler') return function (f) { return builder(f, fail); };
      if (name === 'withFailureHandler') return function (f) { return builder(ok, f); };
      return function () {
        var a = Array.prototype.slice.call(arguments);
        fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) })
          .then(function (r) { return r.json(); })
          .then(function (j) { if (j.error) { fail && fail(new Error(j.error)); } else { ok && ok(j.result); } })
          .catch(function (e) { fail && fail(e); });
      };
    } });
  }
  return builder(null, null);
})() } };
</script>`;

http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    try {
      const html = g.doGet().getContent().replace('<head>', '<head>' + SHIM);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (e) {
      res.writeHead(500); res.end(String(e.stack));
    }
    return;
  }
  const m = req.url.match(/^\/api\/([A-Za-z0-9]+)$/);
  if (req.method === 'POST' && m) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const fn = m[1];
      let payload;
      try {
        if (typeof g[fn] !== 'function' || fn.endsWith('_')) throw new Error('Script function not found: ' + fn);
        const result = g[fn].apply(null, JSON.parse(body || '[]'));
        payload = { result: JSON.parse(JSON.stringify(result === undefined ? null : result)) };
      } catch (e) {
        payload = { error: e.message };
      }
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      }, 120); // simulate network latency
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
}).listen(PORT, () => console.log(`SciPlora dev preview (${MODE}) on http://localhost:${PORT}`));
