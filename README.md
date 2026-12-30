# SciPlora Command Center

Internal social media management and automation system for **SciPlora** (*Play • Explore • Discover*): short educational science videos in Indonesian for children aged 3–5 and their parents. It covers YouTube Shorts, Instagram Reels, TikTok and Facebook Reels.

![Overview page](docs/overview.png)

| Publishing | Analytics |
|---|---|
| ![Publishing page](docs/publishing.png) | ![Analytics page](docs/analytics.png) |

*Screenshots show demo data.*

## Highlights

- **One dashboard for four platforms:** episodes, production checklist, captions, schedule, publishing records and analytics.
- **Zero running cost:** Google Apps Script, Sheets and Drive. No server, framework, paid API or npm dependency.
- **Automation:** Drive folders per episode, rule-based captions per platform, daily reminder and Monday report by email.
- **YouTube integration:** imports the Shorts already on a channel and records their public numbers.
- **Careful with data:** validation on the server, locked writes, duplicate prevention, append-only analytics history. Missing numbers are shown as missing, never guessed.
- **Tested:** 189 local checks with in-memory mocks of the Google services. The suites also run inside Apps Script on a temporary spreadsheet.

## Try it locally

Needs only Node.js. It uses demo data and no Google account.

```bash
npm test
node tests/dev-server.js --port=8765
```

Then open <http://localhost:8765>.

## Status

Phases 0 to 5 are built and in use. The publishing screen sent one real video with cover and publish time from the computer to YouTube (2026-12-16); it went public by itself at its time. Posting to Instagram, TikTok and Facebook is done by hand in each platform's own tool; the dashboard keeps the plan and the records. Automatic Threads posts are off by default; one real test post was published and is visible without signing in (2026-12-28).

The rest of this file is the full technical and setup documentation.

---

## 1. Zero-cost stack

| Component | Technology | Cost |
|---|---|---|
| Backend | Google Apps Script (V8) | Free (consumer quotas) |
| Database | Google Sheets (`SCIPLORA_DATABASE`) | Free |
| Storage | Google Drive (`SCIPLORA_COMMAND_CENTER`) | Free (15 GB shared account quota) |
| Hosting | Apps Script Web App (HTML Service) | Free |
| Frontend | HTML, CSS, vanilla JavaScript; Google Fonts "Plus Jakarta Sans" | Free |
| Scheduler | Apps Script time-driven trigger (daily reminder) | Free |
| Email | `MailApp` (daily reminder, weekly report) | Free (daily quota) |
| Captions | Rule-based templates in `CaptionService.gs` | Free (no AI API) |
| Local tests / preview | Node.js, no npm dependencies | Free |

No paid APIs, AI services, frameworks or third-party automation are used. Nothing is posted by itself except YouTube videos you scheduled and, only if you turn it on, one Threads post per new YouTube video.

---

## 2. Project structure

```
sciplora-command-center/
├── appsscript.json        Manifest: V8, Asia/Jakarta, scopes, web app = MYSELF only
│
├── Config.gs              Constants, enums, SCHEMA (10 tables), default settings,
│                          UI constants (Phase 1), automation constants (Phase 2)
├── Utils.gs               Time (ISO +07:00), IDs, LockService wrapper, API responses
├── ValidationService.gs   Schema-driven validation and normalization
├── Database.gs            Spreadsheet lookup, schema setup/verify, generic CRUD, settings
├── ActivityLogger.gs      Append-only ACTIVITY_LOG
├── DriveService.gs        Root folder; episode folders (AUTO-01); Drive validator (AUTO-05)
├── Code.gs                setupDatabase, verifyDatabase, getSystemHealth, doGet, include
│
├── DashboardService.gs    getAppBootstrap, getDashboardSummary
├── EpisodeService.gs      Episode CRUD, approve (+ Drive folder), createEpisodeFolder, safe delete
├── ProductionService.gs   Production checklist, completion %, production monitor (AUTO-03)
├── PublishingService.gs   Platform publication records (record keeping) + SCHEDULE sync
├── PublishingWorkflow.gs  Phase 3: slot planner, reschedule, failed/retry, workflow, history, CSV
├── CaptionService.gs      Caption generator and editing (AUTO-02)
├── Scheduler.gs           Daily reminder (AUTO-04), readiness check (AUTO-05), triggers
├── NotificationService.gs Email building and sending (MailApp)
├── AnalyticsService.gs    Read-only analytics summary (latest snapshot per episode + platform)
├── AnalyticsInput.gs      Phase 4: manual snapshots, CSV import, episode history, weekly/monthly gains
├── WeeklyReport.gs        Phase 4: Monday performance report (AUTO-07)
├── YouTubeSync.gs         Phase 5: read-only YouTube metrics
├── SettingsService.gs     Read + validated update of SETTINGS
│
├── Index.html             Dashboard page (template; includes Styles + Scripts)
├── Styles.html            All CSS; palette variables in :root
├── Scripts.html           All client JavaScript (google.script.run only)
│
├── Tests.gs               runPhase0Tests(): Phase 0 suite
├── TestsPhase1.gs         runPhase1Tests(): dashboard API suite
├── TestsPhase2.gs         runPhase2Tests(): automation suite
├── TestsPhase3.gs         runPhase3Tests(): publishing workflow suite
├── TestsPhase4.gs         runPhase4Tests(): analytics, CSV import and weekly report suite
├── TestsPhase5.gs         runPhase5Tests(): YouTube sync suite (fake YouTube)
├── YouTubeUpload.gs       Upload permission and private uploads (in test)
├── TestsPhase5Upload.gs   runPhase5UploadTests(): upload suite (fake Google)
├── PublishStudio.gs       Publishing screen: text per platform, upload in parts, cover, schedule (in test)
├── TestsPhase5Publish.gs  runPhase5PublishTests(): publishing screen suite (fake YouTube)
├── ThreadsService.gs      One Threads post per new YouTube video, off by default
├── TestsPhase5Threads.gs  runPhase5ThreadsTests(), runPhase5ThreadsTests2(): Threads suites (fake Threads)
├── TestsPhase5Import.gs   runPhase5ImportTests(): Shorts-to-episodes suite (fake YouTube)
├── tests/
│   ├── gas-mock.js        In-memory mocks: SpreadsheetApp, DriveApp, MailApp, ScriptApp, HtmlService, …
│   ├── run-tests.js       Local test runner (npm test)
│   └── dev-server.js      Local dashboard preview with mock data (no Google needed)
├── docs/                  Screenshots; home page and privacy policy (GitHub Pages)
├── .claude/launch.json    Preview configurations for the local dev server
├── .claspignore           Pushes only *.gs, *.html, appsscript.json
└── README.md
```

In Apps Script, a function whose name ends in `_` is private. The browser cannot call it through `google.script.run`.

---

## 3. Database schema

The schema is unchanged since Phase 0: no column was added, renamed or moved. There is one spreadsheet with 10 tabs. Row 1 holds the headers. Each record has a generated unique ID such as `EP-1A2B3C4D`. Row numbers are never used as identifiers.

| Sheet | Primary key | Uniqueness rule | Notes |
|---|---|---|---|
| EPISODES | `episode_id` (EP-) | `episode_number` | `drive_folder_id` is set by AUTO-01 |
| PRODUCTION | `production_id` (PRD-) | `episode_id` | Created on approval; 7 step statuses: PENDING / IN_PROGRESS / DONE |
| PUBLISHING | `publication_id` (PUB-) | `episode_id` + `platform` | One record per platform per episode |
| CAPTIONS | `caption_id` (CAP-) | `episode_id` + `platform` | Drafts from the caption generator; editable |
| SCHEDULE | `schedule_id` (SCH-) | `episode_id` + `platform` + `scheduled_at` | Mirrors dated publications; `notification_sent` prevents repeat reminders |
| ANALYTICS | `analytics_id` (ANL-) | `episode_id` + `platform` + `recorded_at` | **Append-only** snapshots |
| ASSETS | `asset_id` (AST-) | `drive_file_id` (when set) | Count shown per episode; no editing UI yet |
| IDEAS | `idea_id` (IDA-) | `title` | No UI yet |
| SETTINGS | `setting_key` | `setting_key` | Edited through validated `updateSetting` |
| ACTIVITY_LOG | `log_id` (LOG-) | — | **Append-only** audit trail |

Conventions:
- **Platforms** are stored as `YOUTUBE`, `INSTAGRAM`, `TIKTOK`, `FACEBOOK`.
- **Timestamps** are ISO-8601 strings in Asia/Jakarta, for example `2026-12-11T17:00:00+07:00`.
- **Text cells** use the plain-text format.
- **Formula guard:** text that starts with `=` is stored literally.
- **Enums** are stored in uppercase.
- **Numbers** must be finite and not negative.

Phase 2 adds one **settings row** (data, not structure): `production_auto_status` (default `true`). `setupDatabase()` adds it only if it is missing.

---

## 4. Server API

Every public function returns `{ success: boolean, data: any, message: string }`. On failure, `data` is `null` and `message` explains why. Every function validates its input on the server. All writes go through the Phase 0 data layer, which handles schema validation, ID generation, timestamps, uniqueness and LockService.

| Area | Function | Notes |
|---|---|---|
| System | `setupDatabase()`, `verifyDatabase()`, `getSystemHealth()` | Phase 0 |
| Web app | `doGet()`, `include(name)` | Renders `Index` |
| Dashboard | `getAppBootstrap()`, `getDashboardSummary()` | Phase 1 |
| Episodes | `getEpisodes()`, `getEpisodeById(id)`, `createEpisode(data)`, `updateEpisode(id, data)`, `deleteEpisode(id)` | Phase 1 |
| | `approveEpisode(id)` | IDEA or ON HOLD → APPROVED, plus **AUTO-01**: Drive folder, 7 subfolders, production record |
| | `createEpisodeFolder(id)` | Creates or repairs the folder without changing status (for episodes approved before Phase 2) |
| Production | `getProductionData()`, `getProductionChecklist(id)` | |
| | `updateProductionChecklist(episodeId, steps)` | Recalculates completion; **AUTO-03** moves the status forward and reports `statusChange` |
| Publishing | `getPublishingData()` (alias `getPublishingQueue`), `createPublication`, `createPublicationsForEpisode`, `updatePublication`, `markAsPublished`, `getCaptions` | Each write also syncs the SCHEDULE row. Phase 3: a PUBLISHED record gets `platform_post_id` from its post URL (when empty) and `last_error` is cleared |
| Publishing workflow | `suggestPublishingSlots(episodeId, {from})` | Read-only proposal: next free preferred day at `publishing_time` |
| | `scheduleEpisode(episodeId, {slots, markScheduled})` | Creates/updates the episode's platform records; PUBLISHED records are never changed |
| | `reschedulePublication(id, scheduledAt)` | Moves one record (future dates only) |
| | `markPublicationFailed(id, reason)`, `retryPublication(id, scheduledAt?)` | FAILED with reason in `last_error`; back to READY |
| | `getPublicationWorkflow(id)` | 7-step checklist, text to paste, native tool link, checks |
| | `getPublicationHistory(filters)`, `exportPublicationHistoryCsv(filters)` | Filters: dates, platform, episode, PUBLISHED/FAILED/CANCELLED |
| Captions | `generateCaptions(episodeId, {overwrite, platforms})` | **AUTO-02**. Existing drafts are kept unless `overwrite: true` |
| | `updateCaption(captionId, data)` | Title, description, hashtags, CTA; platform limits enforced |
| Automation | `runDailyJobs()` | **AUTO-04** trigger handler; also behind "Send today's reminder now" |
| | `previewDailyReminder()` | Same checks; sends and writes nothing |
| | `validateReadyToPublish(episodeId?)` | **AUTO-05** readiness report (read-only) |
| | `setupTriggers(which?)`, `removeTriggers(which?)`, `getAutomationStatus()` | `which` = `'daily'`, `'weekly'` or empty for both. Only SciPlora triggers are touched |
| | `runWeeklyReport(options?)` | **AUTO-07** Monday trigger handler. Emails last week's report once; `{force: true}` sends again |
| | `previewWeeklyReport()` | Same report; sends and stores nothing |
| Analytics | `getAnalyticsData()` (alias `getAnalyticsSummary`) | Latest snapshot per episode and platform; nothing is estimated |
| | `saveAnalytics(data)` | One snapshot of cumulative counters. Engagement rate is computed; warns when a counter goes down |
| | `importAnalyticsCsv(csvText, {dryRun})` | Checks (default) or imports a CSV; duplicates skipped, errors per line |
| | `getEpisodeAnalytics(episodeId)` | Snapshot history per platform |
| | `getAnalyticsTrends({granularity, periods})` | Gains per week or month (differences between snapshots) |
| Settings | `getSettings()`, `updateSetting(key, value)` | Changing `daily_job_hour` / `weekly_report_hour` moves an installed trigger |
| Threads | `getThreadsStatus()`, `checkThreadsConnection()`, `saveThreadsTemplate(text, topic?)`, `previewThreadsPost(text?)`, `setThreadsEnabled(on)`, `sendThreadsTest()`, `retryThreadsPost(videoId)` | Settings card. The test post is real and public |
| | `runThreadsJob()` | 15-minute trigger handler; does nothing while the feature is off |
| Tests | `runPhase0Tests()` … `runPhase4Tests()` | Temporary spreadsheet and Drive folder, moved to the trash afterwards |

---

## 5. Dashboard

Visual direction: dark teal floating sidebar with gold icons, white rounded cards, mustard-gold primary buttons. Phoebe and the SciPlora illustrations are not used or recolored.

| Module | What you can do |
|---|---|
| **Overview** | Summary cards, pipeline, weekly progress, 7-day strip, upcoming publications, platform overview, activity, performance |
| **Episodes** | Search, filter, create, edit, delete. The detail view adds:<br>• **Approve** (creates the Drive folder) and **Open / Create / Repair Drive folder**.<br>• **Caption drafts:** generate, regenerate (with confirmation), and edit with live length limits and a copy button.<br>• **Check readiness.** |
| **Production** | Checklist steps; the status follows the checklist automatically (toast "status → …") |
| **Publishing** | Platform cards, **Readiness check**, **Plan episode**.<br>• **Records:** click a row for its workflow; Edit opens the record form ("Use this draft" copies a caption draft).<br>• **Calendar:** month and week views, platform/status filters; click an item to move, publish or retry it.<br>• **History:** date, platform and status filters (published, failed, cancelled), post IDs, **Export CSV**. |
| **Analytics** | KPI cards, **gains per week/month** (chart + table, Unknown count), platform comparison, episode ranking (click for snapshot history).<br>• **Add snapshot**, **Import CSV** (check, then import), **Weekly report** preview and send. |
| **Settings** | **Automation card:**<br>• Shows trigger status, recipient, mail quota and last run.<br>• Buttons: Turn on/off the daily reminder, Preview today's reminder, Send now.<br>• Monday report: trigger status, last report, Preview report, Turn on/off.<br>• The setting groups now include "Auto status from checklist". |

---

## 6. Automation (Phase 2)

### AUTO-01 — episode folders
Approving an episode creates `EP003_<title>` inside `SCIPLORA_COMMAND_CENTER` with `01_Script`, `02_Voiceover`, `03_Assets`, `04_Animation`, `05_Render`, `06_Cover` and `07_Social_Media`. It also creates the production record and logs both steps.

**Duplicate prevention.** The folder is chosen in this order:
1. the stored `drive_folder_id`;
2. a single existing folder named `EP003` or `EP003_…`;
3. a new folder.

If two `EP003…` folders exist, the system refuses and asks you to keep one. **Repair folder** adds missing subfolders and touches nothing else.

**Safety.**
- Drive work happens before the status change. If Drive fails, the episode stays as it was.
- Nothing in the code deletes, moves, renames or trashes Drive items.

### AUTO-02 — caption generator
Fixed Indonesian templates are combined with the episode's title, topic, hook, description and category, and with settings (brand, mascot, CTA, hashtag templates). The same episode always gives the same drafts.

| Platform | Draft contents |
|---|---|
| YouTube | Search-friendly title (`… \| Sains Seru bersama Phoebe`), description, CTA, hashtags |
| Instagram | Hook line, parent-friendly text with a tip for Ayah & Bunda, CTA, hashtags |
| TikTok | Short conversational hook, short caption, CTA, hashtags |
| Facebook | Friendly educational text, CTA, hashtags |

Hashtags are the default tags, plus the platform tags, plus tags made from the topic and category, with duplicates removed. Conservative limits per platform:

| Platform | Title | Full caption | Hashtags |
|---|---|---|---|
| YouTube | 100 | 5000 | 15 |
| Instagram | 150 | 2200 | 30 |
| TikTok | 150 | 2200 | 10 |
| Facebook | 150 | 5000 | 10 |

The limits are in `CAPTION_LIMITS`; check the platforms' help pages if they change.

### AUTO-03 — production monitor
After each checklist save, the status moves forward to what the checklist supports:

| Checklist state | Status |
|---|---|
| Script done | SCRIPT READY |
| Script, voice-over and assets done | ASSET READY |
| … and animation started | ANIMATION |
| Animation done and render started | RENDERING |
| Render done | REVIEW |
| All 7 steps done | READY TO PUBLISH |

Rules:
- The status never moves backwards.
- It only changes for APPROVED … READY TO PUBLISH episodes. IDEA, ON HOLD, REJECTED and PUBLISHED are never changed.
- Turn it off with the setting **Auto status from checklist = false**.

### AUTO-04 — daily publishing reminder
`runDailyJobs` runs from one time-driven trigger at `daily_job_hour` (Jakarta time). You install the trigger yourself: Settings → Automation → **Turn on daily reminder**, or run `setupTriggers` in the editor.

Each run:
1. Syncs SCHEDULE with the publication records.
2. Lists publications scheduled **today** and overdue ones.
3. Checks each for a video (a video URL, or a file in `05_Render`), a caption, hashtags, date and cover.
4. Emails the recipient (`notification_email`, or the script owner) **only when something new is scheduled today**.
5. Marks the announced SCHEDULE rows with `notification_sent = TRUE` and status `NOTIFIED`, so nothing is announced twice.

The email holds titles, platforms, times and the problems found. It contains no IDs or secrets. The dashboard link appears once the web app is deployed.

### AUTO-05 — Drive validator / readiness check
`validateReadyToPublish` checks:
- the Drive folder and its 7 subfolders;
- the required files: a video in `05_Render` and an image in `06_Cover`;
- file naming: every file should start with `EP003_`;
- a publication record for each enabled platform;
- captions, hashtags and dates;
- video and cover links. Drive links are opened to confirm the file exists and is not trashed. Other links are checked for format only, because opening them would need an extra OAuth scope.

**Red** items block publishing. **Gold** items are warnings.

---

## 7. Publishing workflow (Phase 3)

Only YouTube can be automatic, through the publishing screen (section 8). For the other platforms, each video is uploaded and scheduled in the platform's own tool (YouTube Studio, Meta Business Suite for Instagram and Facebook, TikTok Studio); the dashboard plans, guides and records it.

**Plan schedule** (episode detail, or Publishing → **Plan episode**):
- Suggests one day for all enabled platforms: the first day from `publishing_days`, at `publishing_time`, that has no other episode scheduled and keeps the week within `publishing_target_per_week`.
- Every date and time can be changed before saving; platforms can be left out. Already-published platforms are shown and never changed.
- Missing records are created as DRAFT. Tick "Already scheduled in each platform's own tool" to set them to SCHEDULED.
- A warning appears when another episode uses the same platform on the same day.

**Workflow** (click any record, calendar item or history row): seven steps derived from the data, never stored:
1. Caption written
2. Hashtags added (optional)
3. Final video available (video URL or a file in `05_Render`)
4. Cover available (optional)
5. Date and time chosen
6. Uploaded and scheduled in the platform's tool (status SCHEDULED)
7. Post URL recorded (status PUBLISHED)

It also shows the text to paste (caption plus hashtags, with a Copy button), links to the platform tool, the video and the Drive folder, and the readiness checks. Actions: **Mark as published** (paste the live URL), **Move**, **Mark failed** (with a reason), **Retry** (FAILED or CANCELLED back to READY), **Edit record**.

**Post IDs:** when a record is published and its post ID is empty, the ID is read from the URL. Recognised forms:

| Platform | URL forms |
|---|---|
| YouTube | `/shorts/ID`, `watch?v=ID`, `youtu.be/ID` |
| Instagram | `/reel/ID`, `/reels/ID`, `/p/ID` |
| TikTok | `/video/ID` |
| Facebook | `/reel/ID`, `/videos/ID`, `watch?v=ID` |

A URL from another site is still saved, with a warning to check it. An ID you typed is never overwritten.

**History export:** CSV (UTF-8, quoted). Cells that start with `=`, `+`, `-` or `@` get a leading `'` so spreadsheets do not run them as formulas.

---

## 8. Analytics (Phase 4)

### How the numbers work
- A **snapshot** is what a platform shows for one video at one moment: views, likes, comments, shares so far (cumulative), plus optional followers gained, watch time (hours) and average retention (%).
- Snapshots are **append-only**. They are never edited or deleted. If a number was wrong, add a newer snapshot with the right value.
- **Totals** on the Analytics page use the latest snapshot of each episode on each platform.
- **Gains per week/month** = latest snapshot in the period − last snapshot before the period, per episode and platform.
  - A video published inside the period counts from 0.
  - A pair with no earlier snapshot is **left out** and counted as "Unknown". Nothing is guessed.
  - A gain is only computed for a metric that both snapshots have.
- **Engagement rate** = (likes + comments + shares) ÷ views × 100. It is shown only when all four were recorded for the same snapshots.
- An empty metric stays empty. It is never stored or shown as 0.

### Entering data
- **Add snapshot** (Analytics page, or **Analytics** in an episode): pick episode and platform, keep the time (now, WIB) and type the numbers the platform shows. `1.234`, `1,234` and `1 234` are all read as one thousand two hundred thirty-four; `45,5` and `45.5` are decimals.
- **Import CSV**: paste text or choose a file (max 1 MB, 2,000 rows), click **Check**, then **Import**.
  - Header row required. Columns in any order: `episode_number` (or `episode_id`), `platform`, `recorded_at`, and any of `views, likes, comments, shares, followers, watch_time, retention`. Indonesian and common names are accepted (`tanggal`, `komentar`, `subscribers` …).
  - Dates: `yyyy-MM-dd`, `yyyy-MM-dd HH:mm` or `dd/MM/yyyy`. A date without a time is stored at 12:00 WIB (or now, for today's date).
  - Platforms: `YouTube`, `yt`, `Instagram`, `ig`, `TikTok`, `Facebook`, `fb` …
  - Comma, semicolon or tab separated; a UTF-8 BOM is fine.
  - Rows already recorded (same episode, platform and time) are skipped. Rows with errors are listed with their line number and are not imported; the valid rows still are.
- The browser reads the file; only its text is sent to the server. Nothing else is uploaded.

### AUTO-07 — weekly report
- `runWeeklyReport` runs from a Monday trigger at `weekly_report_hour` (Jakarta time). Turn it on in **Settings → Automation → Turn on weekly report**, or run `setupTriggers('weekly')` in the editor.
- It covers the previous Monday–Sunday: views gained (with the change vs the week before, when both weeks have data), engagement, per-platform gains, the 5 best episodes, what was published, and how many publications are scheduled this week. A "About the data" list explains anything missing.
- Each week is emailed **once**. The week sent is stored in the Script Property `SCIPLORA_LAST_WEEKLY_REPORT`. **Preview** sends nothing; **Send again** asks first.
- The email holds no IDs, addresses or secrets other than the recipient line.

### YouTube sync (Phase 5)
**Analytics → Sync YouTube** reads the numbers of your published YouTube records and saves them as normal snapshots. It is off until you connect a channel.

**Shorts appear by themselves.** Once a channel is connected, opening the dashboard (and the daily job, if its trigger is installed) does two things:
- Every public Short that is not recorded yet becomes an episode with status PUBLISHED and a PUBLISHED YouTube record: title (without `| SciPlora` and hashtags), description, link and real publish time. Numbering follows the publish date, after the highest existing number.
- Today's numbers are saved, one snapshot per episode per day.

Rules:
- **Same title as a planned episode:** the Short is linked to that episode instead. Emoji, case and punctuation are ignored.
- **Held for your choice:** while an episode still has an open YouTube record, a Short with another title is not added automatically, because it may be that episode. Open **Sync YouTube** and choose **Add as new episode**, or mark the planned record as published with the link.
- **Short** means a public video of at most 3 minutes; YouTube offers no exact "is a Short" field.
- No Drive folder or production record is created, so the production bar of these episodes shows 0%.
- Published episodes cannot be deleted (existing rule). To keep a video out of the totals, do not add it.
- Later title or description changes on YouTube are not copied.

**Manual check:**

1. Type the channel handle, for example `@SciPlora`, then **Find channel → Use this channel** (once). Leave the handle empty if the channel belongs to the Google account that runs the dashboard.
2. **Check numbers** shows what YouTube reports. Nothing is saved.
3. **Save** reads the numbers again and stores them.

| Column | Source |
|---|---|
| views, likes, comments | YouTube Data API, current totals |
| shares, followers (subscribers gained), watch_time (hours), retention (%) | YouTube Analytics API, a few days behind |

- **Public statistics mode** (connected by handle) is for a channel on another Google account. Only views, likes and comments are read. Shares, subscribers, watch time and retention stay empty, and **without shares no engagement rate is calculated** for those snapshots or for totals that include them. To record them, add a full snapshot from YouTube Studio after the sync; the latest snapshot is the one shown in totals.
- **Read-only:** the two permissions end in `.readonly`. The sync code cannot upload, edit or delete anything on YouTube. There is no token to store.
- **Missing numbers stay empty.** If YouTube does not report comments (for example when they are turned off), that column is empty and no engagement rate is calculated.
- **Engagement can read slightly low** for new videos, because shares arrive later than views.
- **Retention above 100%** is left empty, because the column accepts 0–100.
- **One snapshot per episode per day.** An episode that already has a YouTube snapshot today (synced, typed or imported) is skipped.
- **Refused with a message:** a link without a video ID, a video on another channel, a deleted video, or one video linked to two episodes.
- **Public functions:** `getYouTubeStatus()`, `findYouTubeChannels(handle)`, `connectYouTube(channelId, {publicOnly})`, `disconnectYouTube()`, `syncYouTubeAnalytics({dryRun})`, `refreshYouTube({add})`.

### Publishing screen (in test)
One video and one cover, with separate text and time for YouTube Shorts, TikTok and Facebook Reels. Instagram is left out. Used with the real YouTube on 2026-12-16: one video in 8 parts (about 2 minutes), then the cover, scheduled. It went public by itself at the scheduled minute, and the record became PUBLISHED. Not confirmed yet with the real YouTube: continuing after a broken connection.

1. **New episode:** choose or drop the video and the cover from this computer, fill in the title, then **Create and continue**. For an existing episode: open it, then **Publish**.
2. Check title, description, hashtags and time per platform. Drafts and a free day are proposed.
3. **Send to YouTube.** The video is uploaded as private with your publish time, then the cover. YouTube makes it public at that time. Keep the page open until it is finished; the dialog may be closed.
4. **TikTok and Facebook:** Copy text, open the platform's tool, choose the same file there, set the time, then press **I scheduled it there**.

Good to know:
- The browser reads the file and sends it in parts of 4 MB through Apps Script to YouTube. Nothing is stored in Drive. At most 500 MB. A Drive link (at most 50 MB) is the fallback.
- After a broken connection, press **Send to YouTube** again with the same file: it continues where YouTube is and never creates a second copy.
- YouTube accepts the cover only after processing the video (checked every 15 seconds, up to 10 minutes). If the page is closed earlier, the video stays scheduled; open **Publish** later and send the cover. Own covers need a channel with a verified phone number.
- The publish time must be at least 15 minutes away. Videos are marked as made for kids.
- After sending, changes to title, time or status here do not change YouTube. Use YouTube Studio; the dashboard says so when you move or cancel the record. To send another file, delete the video in YouTube Studio, then press **I deleted it there**.
- The record becomes PUBLISHED when the dashboard opens, or the daily job runs, after the video is public.
- **Public functions:** `getPublishingPlan(id)`, `savePublishingPlan(id, items)`, `startYouTubeVideo(id, file)`, `sendYouTubeVideoPart(uploadId, offset, base64)`, `sendYouTubeVideoFromDrive(id, link)`, `getYouTubeVideoState(id)`, `setYouTubeCover(id, base64)`, `releaseYouTubeVideo(id)`.

### YouTube upload permission and test
**Settings → YouTube upload** can send one Drive video (at most 50 MB) to the channel as **private**. The publishing screen above uses the same permission. Tried with the real YouTube on 2026-12-16: one 33 MB video, uploaded as private in 15 seconds.

The channel is on another Google account than the dashboard, so it needs its own permission through a free OAuth client. One-time setup, done by the owner:

1. Open <https://console.cloud.google.com>, create a project, for example "SciPlora Uploader". No billing account is needed.
2. **APIs & Services → Library:** enable **YouTube Data API v3**.
3. **Google Auth Platform:** fill in the app name and your email, choose audience **External**. Under **Branding**, add a home page and a privacy policy link (this project uses its [GitHub Pages site](https://taurusnef.github.io/sciplora-command-center/), source in `docs/`) and its domain under **Authorized domains**. Do not upload a logo: that requires verification. Then **Audience → Publish app**. While the status is "Testing", Google ends the permission after 7 days. Alternative: audience **Personal** needs no links, but then only the account that created the project can give permission, so the channel's account must create it.
4. **Clients → Create client → Web application.** Under **Authorized redirect URIs** paste the address shown in Settings → YouTube upload.
5. In the Apps Script editor: **Project Settings → Script Properties**, add `SCIPLORA_YT_CLIENT_ID` and `SCIPLORA_YT_CLIENT_SECRET`. Do not put them in a file or send them in a chat.
6. Settings → YouTube upload → **Allow uploads**. Choose the account and channel that own SciPlora.

- **Permissions:** `youtube.upload` and `youtube.readonly`. The code only uploads; it has no function that edits or deletes a video.
- **Secrets** stay in Script Properties. They are not shown in the dashboard and not logged.
- **Wrong channel:** the permission is withdrawn at once and nothing is stored.
- **Lost connection:** the next attempt first asks YouTube whether the video arrived, so no second copy is made.
- **Public functions:** `getYouTubeUploadStatus()`, `startYouTubeUploadAuth()`, `youTubeUploadCallback(e)`, `uploadYouTubeTestVideo(link)`, `disconnectYouTubeUpload()`.

### Automatic Threads posts (off by default)
**Settings → Automatic Threads posts** publishes one text post with the YouTube link for every new video, Short or long. The video is not uploaded to Threads. **Tried with the real Threads on 2026-12-28:** a Meta app without App Review published one test post, and it opens without signing in. Automatic posts for two new Shorts followed on 2026-12-29 and 2026-12-30. Not proven yet: an automatic post for a long video and the token renewal. With another app or account, send a test post first and look at it while signed out.

One-time setup, done by the owner:

1. Open <https://developers.facebook.com>, create an app with the **Threads** use case. It needs the permissions `threads_basic` and `threads_content_publish`.
2. Under the app's roles, add the SciPlora Threads account as **Threads Tester** (exact username, dots included; the plain **Tester** role is a different one). Accept the invitation in the Threads account settings, under website permissions.
3. Create a **long-lived** access token for that account in the app. Keep the Threads profile public.
4. In the Apps Script editor: **Project Settings → Script Properties**, add `SCIPLORA_THREADS_TOKEN`. Do not put it in a file or send it in a chat.
5. Settings → **Check connection** (shows the account name) → **Send test post** → check it while signed out, then delete it in Threads.
6. **Turn on automatic posts.** This installs a separate trigger that runs every 15 minutes.

How it behaves:
- **Text:** the template with `{title}` and `{url}`. The title is used without `| SciPlora` and hashtags, and a full stop after a title that ends in `?` or `!` is left out. Threads allows 500 characters and counts an emoji as 3 or 4 or more. A longer text is refused with a message, never cut off. Threads makes only the first hashtag clickable.
- **Topic / community:** optional, one per post, at most 50 characters, without a period or `&`. The Threads API has no setting for communities, only this topic. Type a community's name exactly as Threads shows it; a real test post on 2026-12-30 got the community's label and showed on the community page for the posting account, which is a member. Whether other members see it is up to Threads and not proven. When it is empty, Threads uses the first hashtag of the text.
- **Only new videos:** public on the connected channel, and public after you turned the feature on. YouTube's own publish time decides, not the typed one. Turning it off and on starts again from that moment. A Short that is held in Sync YouTube is not posted until you add it.
- **Long videos** (over 3 minutes) get the same template with their normal `watch` link. They do not become episodes in the dashboard. Live streams and premieres wait until they are over.
- **At most one post per video and per episode.** A record is stored before Threads is contacted, only one run works at a time, and after a lost answer the same prepared post is asked about instead of making a new one. If Threads cannot say what happened, the post is marked FAILED and you decide.
- **After a new deployment:** the trigger keeps running the version it was installed from. Turn automatic posts off and on again so it uses the new code, and do not archive the old deployment before that.
- **Timing:** one new video per run, so usually within 15 to 20 minutes after it goes public.
- **Token:** valid for 60 days and renewed every week while the feature is on. If that fails, Settings shows it and you get an email, at most one a day. While the feature is off the token is not renewed.
- **Storage:** template, start date and post IDs are in Script Properties, not in the spreadsheet, so a copy of the spreadsheet does not include them. Posts are also in the activity log. Do not delete the `SCIPLORA_THREADS_POST_…` properties: they prevent double posts.

The other platforms are covered in [PHASE5_API_FEASIBILITY.md](PHASE5_API_FEASIBILITY.md).

---

## 9. Transferring files to Google Apps Script

### Option A: Copy and paste
1. **Replace** the content of these files with the versions from this folder:

   | Files | Status |
   |---|---|
   | `Config.gs`, `Scheduler.gs`, `Scripts.html`, `appsscript.json` | Changed in Phase 5 |

   To see `appsscript.json`, turn on **Project Settings → Show "appsscript.json" manifest file in editor**.
2. **Add** three new script files: `YouTubeSync`, `TestsPhase5` and `TestsPhase5Import` (no `.gs`).
3. Leave every other file as it is.
4. Save all files (Ctrl+S).

### Option B: clasp
```powershell
clasp push
```

### After transferring (once)
- Phase 5 needs no `setupDatabase` run: no settings or columns were added.
- **You must authorize the script again**, because the manifest asks for two new permissions: `youtube.readonly` and `yt-analytics.readonly`. Run any function in the editor, or open the test web app, and accept them. Google shows an "unverified app" screen for a script owned by a Gmail account.
- **Until you do, the dashboard and any installed triggers may stop working**, so do it right after saving.
- If the script uses its own standard Google Cloud project, also enable *YouTube Data API v3* and *YouTube Analytics API* there. The default project needs nothing extra.

---

## 10. Testing in Apps Script

1. Run the test suites:
   - `runPhase0Tests`: expect 24/24.
   - `runPhase1Tests`: expect 15/15.
   - `runPhase2Tests`: expect 15/15.
   - `runPhase3Tests`: expect 11/11.
   - `runPhase4Tests`: expect 10/10.
   - `runPhase5ImportTests`: expect 9/9 (fake YouTube).
   - `runPhase5UploadTests`: expect 10/10 (fake Google).
   - `runPhase5PublishTests`: expect 12/12 (fake YouTube).
   - `runPhase5ThreadsTests`: expect 12/12, and `runPhase5ThreadsTests2`: expect 15/15 (fake Threads). While automatic posts are on, start the Phase 5 suites right after a 15-minute run (see **Executions**): they replace the connected channel for a few minutes, and a real run in that time could skip a new video.
   - `runPhase5Tests`: expect 12/12. It uses a fake YouTube, so it does not prove the real connection.

   The Phase 1–5 suites use a temporary spreadsheet and a temporary Drive folder (both trashed afterwards), capture emails instead of sending them, and never create triggers.
2. Run `verifyDatabase`. Expect `"healthy": true`.
3. Open **Deploy → Test deployments → Web app URL** and check:
   - **Episodes:** create a test episode and approve it. A folder `EP0xx_…` with 7 subfolders appears in `SCIPLORA_COMMAND_CENTER`.
   - **Captions:** in the episode, click **Generate captions** and edit one draft.
   - **Production:** tick Script twice (In progress → Done). The status becomes SCRIPT READY.
   - **Readiness:** click **Check readiness**. Missing video and cover are red. Put a file named `EP0xx_video.mp4` in `05_Render` and an image in `06_Cover`, then check again.
   - **Reminder:** create a platform record scheduled for today. In **Settings → Automation**, use **Preview today's reminder** (sends nothing), then **Send today's reminder now** (one email). Sending again sends nothing.
   - **Trigger:** click **Turn on daily reminder**. In the editor, **Triggers** (clock icon) shows one `runDailyJobs` trigger.
   - **Plan (Phase 3):** open the test episode → **Plan schedule**, adjust a time, save. Four records appear with dates; the calendar (Week view) shows them.
   - **Workflow:** click one record. Move it, mark it failed with a reason, retry it, then paste a real post URL in **Mark as published** and check the post ID in History.
   - **Export:** History → **Export CSV** → Download (or Copy CSV if the download is blocked).
   - **Snapshot (Phase 4):** Analytics → **Add snapshot** for the test episode with real numbers from a platform. Add a second one with a lower view count: it saves with a warning.
   - **CSV:** Analytics → **Import CSV** → **Template**, fill two rows (one with a wrong episode number), **Check**, then **Import**. Importing the same text again adds nothing.
   - **Report:** Analytics → **Weekly report** → preview, then **Send now** (one email). **Settings → Automation → Turn on weekly report**; the editor's Triggers page shows one `runWeeklyReport` trigger (Monday) next to the daily one.
   - **YouTube (Phase 5):** Analytics → **Sync YouTube** → type `@SciPlora` → **Find channel**. Your SciPlora channel must be listed. With one published Short recorded, **Check numbers** and compare with YouTube Studio before you **Save**.
4. Clean up: delete the test episode. Its Drive folder stays, because the system never deletes Drive items; trash it by hand.

---

## 11. Deploying the web app (manual)

1. **First time:** click **Deploy → New deployment → Web app**. Set **Execute as: Me** and **Who has access: Only myself**. Do not choose "Anyone".
2. **Updating an existing deployment:** go to **Deploy → Manage deployments → Edit**, set **Version: New version**, and click **Deploy**. The URL stays the same.
3. **The daily and weekly triggers run the saved code (HEAD)**, not a deployment version. After you paste new code, the trigger uses it immediately.

---

## 12. Local development (no Google needed)

| Command | Purpose |
|---|---|
| `npm test` | Runs all suites against mocks (189 checks) |
| `node tests/dev-server.js` | Dashboard preview with fake demo data at http://localhost:8765 |
| `node tests/dev-server.js --empty` | Preview with an empty database |
| `node tests/dev-server.js --no-token` | Preview the Threads card before its setup |
| `node tests/dev-server.js --no-setup` | Preview the "database not initialized" screen |

In the preview:
- Drive, mail and triggers are in-memory mocks. "Send reminder" sends nothing.
- The demo data is fake and exists only in memory.
- **The mocks are not Google.** Always confirm in Apps Script (§10).

---

## 13. Security

- **Access:** the web app is restricted (`access: MYSELF`, `executeAs: USER_DEPLOYING`).
- **Writes:** the frontend never touches the spreadsheet. Every change goes through validated server functions under LockService.
- **Secrets:** Script Properties are never sent to the browser. The "last daily run" status is kept in a Script Property and contains no personal data.
- **Escaping:** text is HTML-escaped on screen and in emails. Formula injection is blocked at the data layer.
- **Activity log:** it records what the automation did. It never records the reminder recipient's address.
- **Scopes:** Phase 5 adds `youtube.readonly` and `yt-analytics.readonly`, both read-only. The YouTube upload adds `script.external_request`, used only to call Google (`YouTubeUpload.gs`, `PublishStudio.gs`) and Threads (`ThreadsService.gs`). Links typed by users are still not fetched.
- **Triggers:** only SciPlora triggers (daily, weekly, Threads) are ever created or removed, each by its own button. None is installed automatically.
- **Drive:** the code never deletes, moves or trashes Drive items. The test suites work only inside their own temporary folder.

---

## 14. Backup and recovery

- **Version history:** Google Sheets keeps it automatically (**File → Version history**).
- **Weekly snapshot:** use **File → Make a copy** of `SCIPLORA_DATABASE`.
- **Deleted items:** the spreadsheet or folders can be restored from Drive Trash within 30 days.
- **Repair:** run `setupDatabase()`, then `verifyDatabase()`. For episode folders, use **Repair folder**.
- **Stop all automation:** Settings → Automation → **Turn off**, or run `removeTriggers`.

---

## 15. Apps Script quotas (free consumer account)

These are Google's published values and can change. Check <https://developers.google.com/apps-script/guides/services/quotas>.

| Limit | Consumer (gmail.com) |
|---|---|
| Script runtime per execution | 6 min |
| Total trigger runtime per day | 90 min |
| Email recipients per day (`MailApp`) | 100 |
| Triggers per user per script | 20 |
| Spreadsheet size | 10 million cells |

Phase 2 usage:
- **Triggers:** one daily trigger, using a few seconds per day.
- **Email:** at most one reminder email per day.
- **Threads (when on):** 96 short runs a day count towards the 90 minutes of trigger runtime. The real duration is not measured yet; look at **Executions** on the first day.
- **Readiness checks:** each opens about 8–10 Drive folders per episode, so a check of several episodes takes a few seconds.

---

## 16. Known limitations

- **Not yet checked in the real web app:** saving a snapshot, a real CSV import, charts and episode history (the database had no episodes on 2026-12-15), the real report email in Gmail and the Monday trigger. The other Phase 4 screens were checked there and `runPhase4Tests` passed. Follow §10.
- **No automatic posting to Instagram, TikTok and Facebook:** publish with each platform's own scheduler, then mark the record as published.
- **Captions are templates:** good drafts, but you should read and adjust them before publishing. They do not invent facts; text comes from your episode fields.
- **Link checks:** non-Drive links (for example YouTube URLs) are checked for format only.
- **ASSETS sheet:** the Drive validator reads Drive directly; it does not fill the ASSETS sheet yet.
- **Folder names:** an episode folder keeps its original name if the title changes later. It is still found by its `EP###` prefix.
- **Planner:** one episode per day is the rule it follows; it does not know about posts made outside the dashboard. Platform post limits and best times are not modelled.
- **Post URLs:** links are not opened; only their form is checked. A YouTube link pasted into a TikTok record is saved with a warning.
- **CSV download:** Apps Script runs the page in a sandbox; if the browser blocks the download, use **Copy CSV**.
- **SCHEDULE rows:** the publication record is the source of truth. A hand-made SCHEDULE row for a platform that has a record at a different time is marked CANCELLED by the sync.
- **Trigger timing:** time-driven triggers fire within the chosen hour, not at an exact minute.
- **The YouTube Analytics API has not been called with a real channel** (shares, subscribers, watch time, retention), because @SciPlora is connected in public statistics mode.
- **YouTube updates when the dashboard opens** or in the daily job, not in real time. Instagram, TikTok and Facebook numbers are still typed in or imported.
- **YouTube counting changed** on 27 August and 16 November 2026, so views from before and after those dates are not directly comparable.
- **Gains need history:** a week's gain needs a snapshot before that week (or a publish date inside it). Record numbers at least once a week, for example every Monday morning.
- **Snapshots cannot be corrected in place:** add a newer snapshot. A wrong row can still be removed by hand in the sheet if really needed.
- **CSV size:** 1 MB / 2,000 rows per import; split bigger files.
- **Weekly report on another day:** if the Monday run fails (for example the mail quota), **Send now** in the dashboard sends that week's report later.

---

## 17. Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Foundation: schema, setup, CRUD, tests | ✅ Accepted in Apps Script |
| 1 | Web dashboard: six modules | ✅ Accepted |
| 2 | Automation: Drive folders, captions, production monitor, reminders, Drive validator | ✅ Accepted |
| 3 | Publishing workflow: planner, per-record workflow, calendar views, failed/retry, history and CSV | ✅ In Apps Script; owner moved on to Phase 4 |
| 4 | Analytics entry, CSV import, trends, weekly report | ✅ Accepted |
| 5 | Official API investigation | Research done, see [PHASE5_API_FEASIBILITY.md](PHASE5_API_FEASIBILITY.md). Read-only YouTube sync in Apps Script, @SciPlora connected, 25 Shorts added and checked against YouTube |
