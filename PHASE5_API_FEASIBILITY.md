# Phase 5: official API feasibility

Researched 2026-12-15 from the platforms' own documentation. Nothing here has been tested with a real account: no API was enabled, no app was registered and no token was created.

**Update, same day:** the owner chose the YouTube metrics sync. It is built (`YouTubeSync.gs`) and tested with a fake YouTube only; see README §8.

**Update 2026-12-16:** the owner asked for automatic upload and scheduling. Decision: YouTube first, through the API; TikTok stays manual because its rules do not allow this use; Facebook Reels later, after a test with the owner's Page. The documentation was checked again: `thumbnails.set` supports Shorts since 3 November 2026 (after processing), and a permission from an OAuth app in "Testing" status ends after 7 days.

## Verdict

| Platform | Read metrics | Publish |
|---|---|---|
| **YouTube Shorts** | **Yes, build first.** Built into Apps Script, no app review, no token to store | Possible since 2 Nov 2026; optional, later |
| **Instagram Reels** | Yes, for your own professional account. Needs a Meta app and a 60-day token | Possible on paper, with open questions |
| **Facebook Reels** | Yes on paper, for your own Page. Needs a Meta app and a Page token | Possible on paper, with open questions |
| **TikTok** | **No.** Private-use apps are not approved | **No.** This use is explicitly listed as not acceptable |

None of the pages read lists a charge for these uses. The limits are quotas and access rules.

## Recommendation

1. **Build read-only YouTube metrics.** It saves the most manual typing for the least setup, and it cannot post, edit or delete anything on the channel.
2. **Then Instagram and Facebook metrics**, if the YouTube connector proves useful and you are willing to register a Meta app.
3. **Keep publishing in the native tools** (YouTube Studio, Meta Business Suite, TikTok Studio). At 3 videos a week the time saved is small, and a mistake is public.
4. **TikTok stays manual:** type the numbers in or import a CSV, as in Phase 4.

## YouTube

**Facts**
- Apps Script includes the YouTube Data and YouTube Analytics APIs as advanced services. They use the script owner's own authorization. [1][2]
- Default daily quota: 10,000 units, plus separate limits of 100 searches and 100 uploads. Reading video statistics costs 1 unit per call. [3]
- The Analytics API reports views, likes, comments, shares, minutes watched and average percentage viewed per video. [4]
- Since 2 November 2026, uploads from unverified API projects are no longer locked to private. Older pages and articles still describe the old rule. [5]
- If an upload does not state its privacy status, it defaults to **public**. [5]
- An upload can be scheduled with `publishAt`, only while the video is private and has never been published. [6]
- The audience setting (`selfDeclaredMadeForKids`) can be set through the API. [6]
- View counting changed on 27 August 2026, and co-views were added on 16 November 2026. Views before and after those dates are not directly comparable. [5]

**Needed for metrics**
- Two new read-only scopes: `youtube.readonly` and `yt-analytics.readonly`. The owner must authorize the script again. A Gmail-owned script shows Google's "unverified app" screen. [7]
- The SciPlora channel must be reachable from the Google account that owns the script.

**Not confirmed**
- Whether the channel works from this account if it is a Brand Account. A first read-only test call will answer this.
- If uploading is built: Apps Script limits one request to 50 MB and one run to 6 minutes [8], so larger videos would need a chunked upload that has to be tested.

## Instagram

**Facts**
- For an account you own or manage, Standard Access is enough. App Review is not needed. [9]
- The account must be a professional (business or creator) account. With Instagram Login, no Facebook Page is needed. [9]
- Long-lived tokens last 60 days and can be refreshed before they expire. [9]
- Available Reels metrics include views, likes, comments, shares, saves and average watch time. Data can be up to 48 hours late. Unavailable metrics come back empty, not 0. [10]
- Publishing is limited to 100 API posts per 24 hours on one page; the carousel section of the same page says 50. Either is far above 3 a week. [11]

**Obstacles to publishing**
- With Instagram Login, Meta downloads the video from a **publicly accessible URL**. [11] Drive files would have to be made public, which this project avoids.
- The direct upload route is only for apps using Facebook Login for Business. [11]

## Facebook

**Facts**
- Reels can be published to Pages only, at most 30 API posts per 24 hours, 3 to 90 seconds long. [12]
- Publishing needs `pages_show_list`, `pages_read_engagement` and `pages_manage_posts`. [12]
- Reels metrics need `read_insights` and `pages_manage_engagement`, plus a Page token from someone allowed to analyze the Page. [13]
- Comments and shares are returned under one metric, `post_video_social_actions`. [13] Whether it separates them must be checked before they are stored in separate columns.

**Not confirmed**
- Content created while a Meta app is in Development mode is visible only to people with a role on the app. [14] The pages read do not settle whether a private app can go Live and publish publicly without App Review.

## TikTok

- The review rules say apps must not be for private or personal use. [15]
- The sharing guidelines give "a utility tool to help upload contents to the account(s) you or your team manages" as a use that is not acceptable. [16]
- Without an audit, posts are private only, and the account itself must be private when posting. [16]
- Sandbox mode works without review, but it exists for trying out an integration. [17] Using it as a permanent data source would be working around the rules, so it is not proposed.

## Proposed first build: YouTube metrics

| Topic | Plan |
|---|---|
| Action | A "Sync YouTube" button first. A daily automatic sync only after the button is proven |
| Which videos | Publications marked PUBLISHED for YouTube Shorts; the video ID is read from the saved post URL |
| Storage | New append-only ANALYTICS snapshots through the existing validation. **No new columns or sheets** |
| Missing values | Left empty, never written as 0 |
| Duplicates | At most one per episode per day; a typed or imported snapshot from today also counts |
| Manual entry and CSV | Stay available and unchanged |
| Failures | A clear message in the dashboard and an activity log entry; nothing partly overwritten |
| Off switch | Off until you turn it on |

**What it needs from you**
- Confirm which Google account owns the SciPlora channel.
- Authorize the two read-only scopes yourself.
- At least one published Short recorded in the dashboard. The database had no episodes on 2026-12-15, so a real sync cannot be tested before then.

## Sources

1. <https://developers.google.com/apps-script/advanced/youtube>
2. <https://developers.google.com/apps-script/advanced/youtube-analytics>
3. <https://developers.google.com/youtube/data/determine_quota_cost>
4. <https://developers.google.com/youtube/analytics/channel_reports>
5. <https://developers.google.com/youtube/data/revision_history>
6. <https://developers.google.com/youtube/data/reference/rest/v3/videos>
7. <https://developers.google.com/apps-script/guides/client-verification>
8. <https://developers.google.com/apps-script/guides/services/quotas>
9. <https://developers.facebook.com/documentation/instagram-platform/overview>
10. <https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights>
11. <https://developers.facebook.com/documentation/instagram-platform/content-publishing>
12. <https://developers.facebook.com/documentation/video-api/guides/reels-publishing>
13. <https://developers.facebook.com/docs/graph-api/reference/video/video_insights>
14. <https://developers.facebook.com/documentation/development/build-and-test/app-modes>
15. <https://developers.tiktok.com/docs/en/app-review-guidelines>
16. <https://developers.tiktok.com/docs/en/content-sharing-guidelines>
17. <https://developers.tiktok.com/docs/en/add-a-sandbox>
