# Changelog

## [7.3.1] - 2027-01-02

### Fixed
- Prevented navbar buttons from wrapping or displacing at narrower viewports in `public/panel.html` and `public/js/load-components.js` by adding `white-space: nowrap` and `flex-shrink: 0` on nav items, compacting spacing and hiding the username text below `1240px`, and switching to the mobile hamburger drawer at `1024px`.

## [7.3.0] - 2027-01-02

### Added
- Enforced a 25-chat limit for students in Aurora AI (Beta) (`api/_lib/ai-beta-helpers.js`, `api/_lib/handlers/ai-beta.js`, `public/ai.html`, `public/css/ai.css`, `public/js/ai-page.js`) with automatic pruning of the oldest chats (unpinned first) when exceeded, a live sidebar chat counter, and bilingual (English and Traditional Chinese) warning notices, while keeping Admin Panel Aurora AI (Admin & Beta) chats unlimited.
- Added per-user rate limiting (`photoDownload`) and Firestore transaction timeout/contention retry handling (`503 BUSY`) in `api/_lib/ratelimit.js` and `api/_lib/handlers/photo-download.js`.
- Added unit tests for student chat pruning, `api/photos.js` prototype-property rejection, malformed-JSON handling, Traditional Chinese feedback validation, and nested Core Web Vitals payloads in `tests/ai-beta.test.mjs` and `tests/security-and-validation.test.mjs`.

### Changed
- Allowed `news`-panel admins (without the `forms` panel) to read published and closed forms in `firestore.rules` and `public/js/admin-news.js` so they can select forms to attach to announcements without accessing form drafts or responses.
- Removed redundant `<link rel="preload" href="panel.html" as="fetch" crossorigin>` tags from public HTML pages to eliminate unused-preload browser console warnings.
- Updated `public/js/admin-gallery.js` to pass the 40 MB `MAX_UPLOAD_BYTES` limit to Google Drive Import instead of `Infinity`.

### Fixed
- Fixed a TDZ `ReferenceError` race condition in `public/js/photos-page.js` by moving `AuroraAuth.onChange` and initial auth-hint setup to the bottom of the module after all `let`/`const` declarations.
- Fixed undeclared `photosSection` and `photosLogsPane` `ReferenceError` crashes in `public/js/admin-gallery.js` on paste and file drag/drop events, restoring drag-and-drop and paste-to-upload in Photo Gallery.
- Fixed Traditional Chinese feedback submissions being blocked in `public/feedbacks.html` and `api/_lib/handlers/feedback.js` by counting CJK characters alongside words, skipping ASCII vowel gibberish checks on CJK text, and adding matching `maxlength` attributes.
- Fixed a leaked 1.5-second Firestore stop-check `setInterval` in `api/_lib/handlers/ai-beta.js` when the initial `chat.get()` throws before entering `try/finally`.
- Fixed persisted Core Web Vitals in `api/_lib/telemetry-store.js` and `api/pageview.js` by writing nested `routes` maps instead of literal dotted field keys and awaiting background telemetry flushes.
- Fixed Backend Status false `permission-denied` failures for limited admins without the `downloads` panel by checking `adminCheck/ping` in `public/js/admin-status.js`.
- Fixed admin sign-out cleanup in `public/js/admin.js`, `public/js/admin-search.js`, `public/js/admin-news.js`, and `public/js/admin-forms.js` so cached search results, live status listeners, and timers are cleared across sessions and limited admins only query permitted collections.
- Fixed active navigation highlighting on Firebase Hosting clean URLs in `public/js/load-components.js` and initial Traditional Chinese `.i18n` rendering on `/ai` (`public/js/ai-page.js`) and `404` (`public/404.html`).
- Preserved `startedAt` on failed `newsDeliveries` writes in `api/_lib/news-email.js` (`{ merge: true }`) so failed delivery records are still cleaned up by the 12-month retention job.
- Updated `firestore.rules` to match `@gtcollege.edu.hk` case-insensitively (`(?i)`).

### Security
- Hardened `api/photos.js` handler dispatch with `Object.create(null)` and `Object.hasOwn()` to prevent unauthenticated prototype-property 500 crashes (`__proto__`) and 300-second timeout hangs (`toString`).
- Removed the hardcoded `/api/pageview` CORS header block and excluded `/api/*` from the frontend HTML header rule in `vercel.json` so dynamic CORS and strict API CSP headers in `api/_lib/http.js` take effect.
- Wrapped `req.body` reads in `try/catch` in `api/_lib/http.js` so malformed JSON payloads return HTTP `400` instead of unhandled HTTP `500` errors.

## [7.2.8] - 2027-01-01

### Fixed
- Changed Firebase `authDomain` in `public/js/firebase-config.js` from `gtcsu-aurora.firebaseapp.com` to `gtcsu-aurora.web.app` so `/__/auth/*` runs same-origin with Firebase Hosting, preventing cross-origin storage partitioning (`missing initial state`) errors on iOS Safari and in-app browsers.
- Added `https://gtcsu-aurora.web.app` to the CSP `frame-src` directive in `firebase.json` and `vercel.json` (retaining `https://gtcsu-aurora.firebaseapp.com`).

## [7.2.7] - 2027-01-01

### Changed
- Scaled up the admin portal loading animation in `public/css/admin-shell.css` (larger panel width, logo/orbit mark, title, status text, percentage, progress bar, and step dots).

## [7.2.6] - 2027-01-01

### Changed
- Removed the card box (background, border, blur, and shadow) around `.boot-panel` in `public/css/admin-shell.css` so the admin loading animation sits directly on the full-screen background.

### Fixed
- Moved `galleryLoaderRaf`, `galleryLoaderValue`, `galleryLoaderTarget`, and `galleryLoaderLastTs` declarations above the initial `showMessage('loading', false)` call in `public/js/photos-page.js` to fix the `Cannot access 'galleryLoaderTarget' before initialization` `ReferenceError` on gallery load.

## [7.2.5] - 2026-12-31

### Changed
- Replaced the plain `Loading photos gallery...` message in the photo gallery (`public/photos.html`, `public/js/photos-page.js`) with a GPU-accelerated aurora progress bar (`transform: scaleX(...)` with tabular percentage and `requestAnimationFrame` smoothing) and an animated 6-card skeleton grid.
- Redesigned the admin portal loading screen (`public/admin-1277.html`, `public/css/admin-shell.css`, `public/js/admin-boot.js`) with a minimal glass card, smooth conic-gradient orbit halo, unified wordmark fade-up, GPU-composited progress bar, cross-fading status text (replacing the typewriter caret), and pulsing step dots (replacing spinning borders), with full `prefers-reduced-motion` support.

## [7.2.4] - 2027-01-01

### Fixed
- Fixed form submission rejecting uploaded audio and video files (such as `.mp3` and `.mp4`) with `A file is not an allowed type. Remove it and add another.` because Firebase Storage keys for media files omit the file extension and `verifyFormFiles()` previously ignored `contentType`, misclassifying them as `raw` without an extension.
- Added `extensionForMime()` and `resolveFormFileMeta()` in `api/_lib/storage-helpers.js`, updated `verifyFormFiles()` in `api/_lib/form-uploads.js` to fall back to the stored `contentType` when determining `rt` and `format`, and updated `normaliseUploadMime()` to resolve known extensions when browsers send `application/octet-stream`.
- Added unit tests for `extensionForMime()`, `resolveFormFileMeta()`, and `normaliseUploadMime()` in `tests/storage-helpers.test.mjs`.

## [7.2.3] - 2026-12-29

### Fixed
- Added `buildTitleSystemPrompt()` in `api/_lib/ai-model.js` and updated `summarizeTitle()` in both `api/_lib/handlers/ai-beta.js` and `api/_lib/handlers/ai-main.js` to explicitly detect the user's message language (ignoring leading `[Name]` sender prefixes in admin chats and assistant replies) so English chats are always titled in English and Chinese chats in Traditional Chinese (Hong Kong).
- Added unit tests for `buildTitleSystemPrompt()` in `tests/ai-model.test.mjs`.

## [7.2.2] - 2026-12-28

### Fixed
- Filtered **Student Chats** (`public/js/admin-ai-student-chats.js`) to only display `@gtcollege.edu.hk` emails in addition to excluding `source === 'admin'` chats, so older non-school admin chats no longer appear in the student list.

## [7.2.1] - 2026-12-28

### Added
- Added automatic fallback to `openrouter/free` (`FALLBACK_OPENROUTER_MODEL`) in `aiChatComplete()` (`api/_lib/ai-model.js`) whenever OpenRouter calls fail on the primary model (such as `deepseek/deepseek-v4.1-flash-1214`) across all configured keys.
- Added a unit test in `tests/ai-model.test.mjs` verifying fallback from `DEFAULT_AI_MODEL` to `openrouter/free` on a 402 error.

## [7.2.0] - 2026-12-28

### Added
- Added an **AI Provider** tab below **Student Chats** in the Admin Panel (`public/admin-1277.html`, `public/js/admin-ai-provider.js`, `public/js/admin.js`, `public/css/admin-feature-widgets.css`) showing OpenRouter credits remaining, total/daily/weekly/monthly usage, key limits, rate limits, tier/key info, and active model configuration (with masked key previews only).
- Added the admin-only `GET /api/ai-provider` route (`api/_lib/handlers/ai-provider.js`, routed via `api/ai.js` and `vercel.json`) to fetch live OpenRouter key and credit information from `/api/v1/key` and `/api/v1/credits` without exposing API keys.

### Changed
- Updated the `ai` panel description in `public/js/admin-panels.js` to include AI Provider usage.

## [7.1.9] - 2026-12-28

### Changed
- Removed the "Misuse tracing only" badge and note text from the **Aurora AI (Beta)** tab in the Admin Panel (`public/admin-1277.html`).
- Added sorting options (**Latest message**, **Latest chat created**, and **Student name**) to the **Student Chats** tab (`public/admin-1277.html`, `public/js/admin-ai-student-chats.js`).

### Fixed
- Filtered out admin-panel chats (`source === 'admin'`) from the **Student Chats** tab (`public/js/admin-ai-student-chats.js`).

## [7.1.8] - 2026-12-28

### Changed
- Changed `DEFAULT_AI_MODEL` in `api/_lib/ai-model.js` from `openrouter/free` to `deepseek/deepseek-v4.1-flash-1214` for faster, more consistent single-call full-context answers (still overridable via the `AI_MODEL` environment variable).

## [7.1.7] - 2026-12-28

### Changed
- Switched Aurora AI (Beta) (`api/_lib/handlers/ai-beta.js` and `scripts/eval-ai.mjs`) to single-call full-context answering (`directPrompt()` / `answerDirectly()` in `api/_lib/ai-grounding.js`), sending all website knowledge (English or Traditional Chinese, ~5K tokens) plus live news and forms and the real multi-turn conversation history directly to the AI model instead of the 3-step selector/composer/verifier pipeline.
- Retained `scopeRefusal()`, `greetingReply()`, `NOT_FOUND` sentinel mapping to `notFoundReply()`, casual-message fallback, and the member-info no-IG / class-number grounding rules.
- Added unit tests for `directPrompt()` and `answerDirectly()` in `tests/ai-grounding.test.mjs`.

## [7.1.6] - 2026-12-28

### Fixed
- Improved elliptical follow-up handling (such as `what about external` or `外務呢？` after asking about the internal VP) in `api/_lib/ai-grounding.js`: expanded `vp` / `內務` / `外務` matching in `TOPIC_EXPANSIONS`, updated `selectionPrompt()` and `composePrompt()` with short follow-up guidance, stopped `TOPIC_EXPANSIONS` from re-introducing stopwords into `extractTerms()`, and weighted body text matches above boilerplate section/label text in `scorePassage()` so `External welfare` partner shops no longer crowd out `Student Union members`.
- Added a regression test in `tests/ai-grounding.test.mjs` verifying `Student Union members` ranks #1 for `what about external` following `whos the internal vp of aurora`.

## [7.1.5] - 2026-12-28

### Changed
- Added lexical/context candidate ranking (`rankPassages()`) in `api/_lib/ai-grounding.js` to surface the most relevant passages first (including follow-up pronoun context) and tightened `selectionPrompt()`, `composePrompt()`, and `verifyPrompt()`.
- For Student Union member info questions, Aurora AI (Beta) now states only the member's role, name, class, and class number without adding unrequested Instagram handles or `@gteyc_aurora2627` promotional text, while explicitly distinguishing class from class number.

### Fixed
- Fixed `hasChineseText()` in `api/_lib/ai-model.js` so English questions mentioning short Chinese names (such as `佐賀燒肉谷` or `山見`) stay in English instead of switching to Traditional Chinese.
- Fixed `parseSelectionResult()` and selector retries in `api/_lib/ai-grounding.js` to accept bare passage-ID JSON arrays and append a strict JSON format reminder on retry.
- Expanded `scopeRefusal()` in `api/_lib/aurora-knowledge.js` to immediately block explicit instruction-reveal and override phrases in English and Chinese.
- Added unit tests covering mixed-language detection, `rankPassages()`, selector retries, member-info rules, and expanded `scopeRefusal()` patterns.

## [7.1.4] - 2026-12-28

### Fixed
- Gated the conversational chat path in `api/_lib/ai-grounding.js` strictly on `isCasualMessage()` so non-casual requests (off-topic questions, live weather, coding homework, and prompt injections) return `notFoundReply()` even if the selector wrongly sets `chat:true`.
- Added `admin password` / `credentials` (and `管理員密碼`) to `scopeRefusal()` in `api/_lib/aurora-knowledge.js`.

## [7.1.3] - 2026-12-28

### Fixed
- Fixed Aurora AI (Beta) replying with the "couldn't find that on the Aurora website" message to casual acknowledgements like `oh alright`, `alright`, `i see`, or `好吧` when the selector omits `chat:true`: added `isCasualMessage()` fallback routing to `chatPrompt()`, expanded selection/chat prompt examples, and added a friendly acknowledgement fallback if the chat reply step fails.

## [7.1.2] - 2026-12-28

### Changed
- Made Aurora AI (Beta) replies warmer and more human, and added a conversational chat path (`{"ids":[],"chat":true}` + `chatPrompt()`) so acknowledgements and small talk like `mhm`, `ok`, or `嗯` get a natural reply instead of the "couldn't find that on the website" message.
- Removed the 12-news / 16-form / 30-field / 100-doc caps in `api/_lib/handlers/ai-beta.js` so Aurora AI (Beta) can read all published news and all published or closed forms (including full descriptions, field descriptions, section headings, and options), while still never accessing form responses, activity logs, or any admin-panel data.

## [7.1.1] - 2026-12-28

### Changed
- Removed source lines (`Sources:` / `來源：`) from Aurora AI (Beta) replies.
- Added that Aurora AI (Beta) uses OpenRouter as its AI backend and that the training option is disabled so messages will not be used for AI model training (in both English and Traditional Chinese), and allowed OpenRouter questions through `scopeRefusal()` while continuing to block key/secret/backend probes.

### Fixed
- Grouped all 12 Student Union members into a single knowledge passage and raised `MAX_PICKS` from 6 to 20 so list questions no longer truncate members or other lists at 6 items.

## [7.1.0] - 2026-12-28

### Added
- Added a Traditional Chinese version of the Aurora AI (Beta) knowledge base, matched passage by passage with the English version.
- Added English and Chinese tests for Aurora AI (Beta) grounding, and `scripts/eval-ai.mjs` to check answers against a live model.

### Changed
- Aurora AI (Beta) now writes a conversational reply from the website passages it finds. A code check and a second model check must both pass, otherwise the reply shows the website text instead.
- Added the official Instagram link to the AI knowledge base, not found reply and unavailable message.

### Fixed
- Corrected the contact email in the home page structured data.
- Fixed the shop list being split inside brackets in AI replies.

## [7.0.4] - 2026-12-28

### Changed
- Aurora AI (Beta) no longer writes its own answers. The model only selects passages from the website knowledge base and the live news and forms. The reply shows those passages unchanged with a source link, or says the information was not found.
- Aurora AI (Beta) now searches the whole knowledge base and the live news and forms for every question instead of matching keywords first.

### Fixed
- Corrected the Instagram handle and contact email in the AI unavailable message.

### Removed
- Removed the model training statement from the AI knowledge base because the website does not publish it.
- Removed the hardcoded winter welfare fallback reply.

## [7.0.3] - 2026-12-28

### Fixed
- Fixed plural and natural-phrasing matching gaps across `KNOWLEDGE_RULES` in `api/_lib/aurora-knowledge.js` (notably `member` failing to match `members`, which omitted the `STUDENT UNION MEMBERS 2026-27` section and caused fabricated names).
- Tightened `systemPrompt` in `api/_lib/handlers/ai-beta.js` to explicitly forbid inventing people's names, roles, classes, or handles, enforce the reply language of the latest user message (English vs Traditional Chinese), and lower completion `temperature` from `0.2` to `0` for stricter website-only grounding.
- Added unit tests for plural and natural SU member queries (`tests/ai-beta.test.mjs`).

## [7.0.2] - 2026-12-28

### Changed
- Added the `openrouter/free` no-training privacy statement and OpenRouter Privacy Policy link (`https://openrouter.ai/privacy`) to the Aurora AI (Beta) knowledge base, and expanded knowledge matching for AI training, third-party privacy, and Gamebooth queries (`api/_lib/aurora-knowledge.js`).
- Added unit tests covering AI training privacy link retrieval and Gamebooth knowledge matching (`tests/ai-beta.test.mjs`).

### Fixed
- Added strict anti-hallucination rules to the Aurora AI (Beta) system prompt requiring it to state plainly when it does not know or lacks details instead of inventing "typical" or past-event examples, prizes, vouchers, or unverified announcement channels (`api/_lib/handlers/ai-beta.js`).

## [7.0.1] - 2026-12-28

### Changed
- Updated Kurtis Lam's profile avatar URL in `public/aboutus.html` to point to the newly uploaded uncompressed image in Firebase Storage.

## [7.0.0] - 2026-12-28

### Added
- Added Firebase Storage gallery and variant management (`api/_lib/storage-gallery.js`) and dependency-free storage validation helpers (`api/_lib/storage-helpers.js`) with unit tests (`tests/storage-helpers.test.mjs`).
- Added an offline, resumable, uncompressed migration script (`scripts/migrate-cloudinary-to-firebase.mjs`) to configure bucket CORS, copy all gallery photos, form uploads, and member profile avatars from Cloudinary into Firebase Storage without compressing originals, and pre-generate 480 px JPEG preview thumbnails.

### Changed
- Migrated all gallery photo storage, direct browser uploads, thumbnail/view preview generation and caching, full-resolution watermarked downloads, and photo deletion from Cloudinary to Firebase Storage (`api/_lib/firebase.js`, `api/_lib/handlers/sign-upload.js`, `api/_lib/handlers/list-photos.js`, `api/_lib/handlers/photo-image.js`, `api/_lib/handlers/photo-download.js`, `api/_lib/handlers/delete-photo.js`, `public/js/admin-gallery.js`).
- Removed client-side image compression on gallery uploads so admin uploads store original files uncompressed up to 40 MB while uploading an optional 480 px JPEG preview thumbnail in parallel (`public/js/admin-gallery.js`).
- Migrated student form image and file uploads, verification, signed downloads, confirmation-email thumbnails, retention purges, and response cleanup tooling to Firebase Storage (`api/_lib/form-uploads.js`, `api/_lib/form-confirmation-email.js`, `api/_lib/handlers/submit-form.js`, `api/_lib/retention.js`, `public/js/form-uploads-client.js`, `public/js/forms-core.js`, `scripts/delete-response.mjs`).
- Migrated member profile avatars and their upload helper script to Firebase Storage (`public/aboutus.html`, `scripts/upload-profiles.mjs`).
- Replaced Cloudinary health, uptime history, and usage checks with Firebase Storage bucket health and per-prefix storage usage monitoring in the Admin Status dashboard (`api/_lib/status.js`, `api/_lib/history.js`, `public/js/admin-status.js`, `public/admin-1277.html`).
- Updated Content Security Policy headers, privacy disclosure, and contributor documentation for Firebase Storage (`vercel.json`, `firebase.json`, `public/disclaimer.html`, `CONTRIBUTING.md`).

### Removed
- Removed the `cloudinary` npm package and `api/_lib/cloudinary-gallery.js`, along with the required `CLOUDINARY_*` environment variables (`package.json`, `package-lock.json`, `api/_lib/status.js`).

## [6.0.6] - 2026-12-27

### Fixed
- Reconciled `#ai-log` message nodes in place during `renderMessages()` instead of rebuilding the list with `replaceChildren()`, stopping existing messages and the active thinking indicator from replaying their bottom-to-top entrance animation while the AI is naming a chat, polling, or thinking (`public/js/ai-page.js`).
- Preserved pending user and thinking nodes across the temporary-to-persisted chat ID swap and adopted newly persisted user messages in place so they no longer flicker or re-animate (`public/js/ai-page.js`).
- Returned the sanitized assistant `message` from `action: 'reply'` and cleared the thinking indicator immediately before refreshing chats and messages in the background, removing the multi-second delay where "Thinking…" stayed visible after the reply finished (`api/_lib/handlers/ai-beta.js`, `public/js/ai-page.js`).

## [6.0.5] - 2026-12-27

### Changed
- Filtered student chats (`source === 'web'` and other users' chats) out of **Aurora AI (Beta)** in the Admin Panel and bumped the admin cache key so they only appear in the dedicated Student Chats tab (`public/js/admin-ai-beta.js`).
- Added smooth sending animations (send button launch, user message pop-in, and assistant thinking entrance) triggered once per sent message (`public/js/ai-page.js`, `public/css/ai.css`).

### Fixed
- Fixed pinning lag and race glitches by tracking per-chat pin sequence IDs and preserving in-flight pin state across background polls, and added FLIP row reordering plus pin dot/icon pop animations (`public/js/ai-page.js`, `public/css/ai.css`).

### Removed
- Removed the **Aurora AI Beta** label from the bottom-right corner of the composer (`public/ai.html`).

## [6.0.4] - 2026-12-27

### Changed
- Updated **Aurora AI (Beta)** to create new chats immediately in the frontend on send instead of waiting for the server before leaving the welcome screen, swapping the temporary chat ID seamlessly once persisted (`public/js/ai-page.js`).
- Added a `title` action in `api/_lib/handlers/ai-beta.js` so the AI names new chats before generating the first reply, with a subtle naming indicator in the sidebar and header (`public/js/ai-page.js`, `public/css/ai.css`).
- Kept the thinking timer running continuously from send across chat creation, AI renaming, and reply generation, and included `startMs` in the completed message thinking-time footer with tabular numerals (`public/js/ai-page.js`, `public/css/ai.css`).

## [6.0.3] - 2026-12-27

### Fixed
- Added the missing `.sky`, `.bg-video`, and `.sky-overlay` fixed full-viewport background styles to `public/css/ai.css` so the injected background video no longer renders unstyled in document flow or collapses to `0x0` under `contain: strict` before/after `aurora-fx.css` loads, preventing screen distortion on load.

## [6.0.2] - 2026-12-27

### Changed
- Rendered the **Aurora AI (Beta)** chat workspace directly on initial load instead of falling back to `#ai-auth-gate` when the auth hint is unknown or false, preventing the sign-in screen flash before Firebase resolves (`public/js/ai-page.js`).
- Moved the **Aurora AI** brand badge with the Aurora logo to the top-left sidebar header, aligned with the sidebar toggle button, and removed the duplicate badge from the top-right header (`public/ai.html`, `public/css/ai.css`).

### Removed
- Removed the bottom-left sidebar info button (`#ai-sidebar-terms-btn`) next to the user profile menu (`public/ai.html`, `public/js/ai-page.js`).

## [6.0.1] - 2026-12-27

### Added
- Added the `/ai` route (**Aurora AI**) to client pageview tracking (`public/js/analytics.js`), the server pageview endpoint (`api/pageview.js`), and the Admin Panel Analytics charts, KPIs, destination filters, and activity logs (`public/js/admin-analytics.js`).

## [6.0.0] - 2026-12-27

### Changed
- Replaced the single `OPENROUTER_API_KEY` environment variable with a newline-separated `AI_KEY` environment variable supporting **OpenRouter**, **Gemini**, and **OpenAI** API keys with sequential fallback (first key, then second, third, etc.) across Aurora AI (Admin), Aurora AI (Beta), feedback moderation, and status checks (`api/_lib/ai-model.js`, `api/_lib/handlers/ai-main.js`, `api/_lib/handlers/ai-beta.js`, `api/_lib/handlers/feedback.js`, `api/_lib/status.js`, `public/js/admin-status.js`).
- Added unit tests for provider detection, `AI_KEY` parsing, per-provider default model selection, and fallback execution (`tests/ai-model.test.mjs`).

## [5.23.3] - 2026-12-27

### Changed
- Made the **Aurora AI (Beta)** chat workspace visible by default in HTML (and hid `#ai-auth-gate` by default) so the sign-in screen no longer flashes before the chat interface renders (`public/ai.html`).

### Removed
- Removed the three-line sort button next to the date group header in the **Aurora AI (Beta)** sidebar (`public/js/ai-page.js`, `public/css/ai.css`).

## [5.23.2] - 2026-12-27

### Removed
- Removed the **Aurora AI (Beta)** loading gate screen and its unused animations so returning signed-in users immediately see the chat workspace while conversations sync in the background (`public/ai.html`, `public/js/ai-page.js`, `public/css/ai.css`).

## [5.23.1] - 2026-12-27

### Changed
- Made **Aurora AI (Beta)** a standalone full-screen page by hiding the shared top navbar and floating bottom-left info button, removing top navbar padding on desktop and mobile (`public/css/ai.css`).
- Added an **Aurora AI** brand badge with the Aurora logo on the left in the top-right header (`public/ai.html`, `public/css/ai.css`).
- Replaced the starburst icon next to the welcome greeting with Aurora's logo (`assets/aurora-logo.png`), removed the unused warm accent variable, and shifted the welcome greeting and composer card upward (`14vh` desktop, `10vh` mobile) so they sit centered (`public/js/ai-page.js`, `public/css/ai.css`).
- Added a pool of English and Traditional Chinese welcome greetings and picked one at random per welcome view (including the seasonal greeting during late December rather than forcing it every time) (`public/js/ai-page.js`).
- Removed the composer `+` quick-prompts button/menu and **Chat** mode pill, and moved the `xxx / 1000` character counter to the bottom left of the composer (kept visible on mobile too) (`public/ai.html`, `public/js/ai-page.js`, `public/css/ai.css`).

### Fixed
- Fixed the oversized **New** chat button in the **Aurora AI (Beta)** sidebar by setting `flex: none;` on `.ai-new-btn` so it no longer stretches vertically inside the flex column (`public/css/ai.css`).

## [5.23.0] - 2026-12-27

### Added
- Added a collapsible left sidebar on desktop, collapsible date-grouped conversation sections (`Pinned`, recent dates, `Older`) with a sort-order toggle, a pinned bottom user profile menu (email, **Aurora AI Terms**, **Sign out**), and a `+` quick-prompts menu inside the composer (`public/ai.html`, `public/js/ai-page.js`, `public/css/ai.css`).

### Changed
- Redesigned the **Aurora AI (Beta)** workspace into a minimal, editorial layout (`Newsreader` serif brand and personalised greeting with starburst mark, sleek `+ New` button, clean dot-prefixed chat list, centred greeting + rounded composer card on the welcome screen, and borderless assistant replies) while keeping the animated Aurora background and omitting upgrade prompts, incognito mode, search, and projects.

## [5.22.3] - 2026-12-27

### Changed
- Refreshed the Aurora AI (Beta) UI (`public/css/ai.css`): gradient accents on gates, buttons and headings, glassier sidebar with active-chat indicator, centred readable message column with asymmetric bubbles and entrance animation, redesigned welcome hero and suggestion chips, floating rounded composer with circular gradient send button, thin themed scrollbars and keyboard focus rings (respecting `prefers-reduced-motion`).

## [5.22.2] - 2026-12-27

### Added
- Added an animated Aurora loading screen (`public/ai.html`, `public/css/ai.css`) with dual rotating glow rings, floating logo, and shimmer progress bar (respecting `prefers-reduced-motion`).

### Changed
- Disabled chat deletion for students in both the public **Aurora AI (Beta)** UI (`public/ai.html`, `public/js/ai-page.js`) and server-side API (`api/_lib/handlers/ai-beta.js`, returning HTTP 403 for non-admin delete requests).
- Shifted the public Aurora AI composer bar left and widened right-side clearance on desktop (`padding-left: 16px`, `padding-right: 176px` in `public/css/ai.css`) so it does not overlap the floating language switch button.

## [5.22.1] - 2026-12-27

### Fixed
- Fixed CI failure in `tests/ai-beta.test.mjs` (where `npm test` runs without `npm install`) by extracting the dependency-free helpers (`AI_BETA_TERMS_VERSION`, `sanitizeChatTitle`, `sortUserChats`, `publicMessageView`) into `api/_lib/ai-beta-helpers.js` so unit tests no longer import `firebase-admin`.

## [5.22.0] - 2026-12-27

### Added
- Added a dedicated **Student Chats** tab right below **Aurora AI (Beta)** in the Admin Panel (`public/admin-1277.html`, `public/js/admin-ai-student-chats.js`, `public/js/admin.js`, `public/js/admin-panels.js`, `public/css/admin-feature-widgets.css`) so authorised admins can search and select a student to inspect all of their Aurora AI (Beta) conversations read-only (with student roster matching, pinned/deleted indicators, and thinking steps).

### Changed
- Moved **Aurora AI** to the left of **About Us** in the navigation bar (`public/panel.html`) and gave it a highlighted aurora gradient pill style with a sparkle icon so it stands out across all pages.
- Updated the public **Aurora AI (Beta)** chat workspace (`public/ai.html`, `public/css/ai.css`) to fill the full viewport edge-to-edge.
- Replaced the composer footer shortcut hint with an AI accuracy reminder ("Aurora AI can make mistakes. Please double check to verify.") with **View Aurora AI Terms** placed directly to its right, and removed the footer notice and terms link from the left sidebar.
- Increased the admin conversation list query limit in `api/_lib/handlers/ai-beta.js` from 100 to 300 so selecting students covers more conversations.

## [5.21.0] - 2026-12-27

### Added
- Launched **Aurora AI (Beta)** on the official public website (`public/ai.html`, `public/css/ai.css`, `public/js/ai-page.js`), accessible from the main navigation bar (`public/panel.html`, `public/sitemap.xml`, `firebase.json`) with full English and Traditional Chinese support.
- Enforced verified school Google account sign-in (`@gtcollege.edu.hk`) and a server-verified **Aurora AI (Beta) Terms of Use** acceptance gate (`aiBetaTerms/{uid}`) before chatting, explicitly disclosing that all conversations are readable by authorised Student Union administrators solely for tracing AI misuse.
- Added cross-device conversation persistence with **pin/unpin**, **rename**, and **delete** actions (`api/_lib/handlers/ai-beta.js`), with student deletions soft-deleted so conversations remain traceable by administrators.
- Upgraded the Admin Panel **Aurora AI (Beta)** tab (`public/admin-1277.html`, `public/js/admin-ai-beta.js`, `public/css/admin-feature-widgets.css`) for misuse tracing with all-user conversation access (`scope=admin`), student/email/title search filtering, owner & deleted badges, and read-only protection when inspecting another user's conversation.
- Added unit tests in `tests/ai-beta.test.mjs` for Aurora AI knowledge matching, key/secret scope refusal, chat title sanitization, pinned-first sorting, and student message sanitization.

### Security
- Added `authenticateAiBetaUser` (`api/_lib/auth.js`), per-minute and daily per-user quotas (`api/_lib/ratelimit.js`), strict server-side chat ownership checks, active chat/turn caps, stripped internal reasoning/steps from student responses, and expanded `scopeRefusal()` (`api/_lib/aurora-knowledge.js`) to block API key/secret/environment-variable probes while keeping `OPENROUTER_API_KEY` strictly server-side behind Firebase App Check and origin/CORS enforcement.

## [5.20.4] - 2026-12-27

### Fixed
- Fixed a `ReferenceError: studentSearch is not defined` crash when loading Admin Panel activity logs (`adminAccessLogs`, `feedbackAdminLogs`, `photoAdminLogs`) by importing `studentSearch` from `./student-roster.js` in `public/js/admin-logs.js`.

## [5.20.3] - 2026-12-26

### Fixed
- Fixed the search input in the Admin Panel page activity logs modal (`#logs-search` in `public/js/admin-analytics.js`) by binding an `input` event listener that resets pagination to page 1 and re-renders the filtered logs.

## [5.20.2] - 2026-12-24

### Changed
- Public website: phone layout made more comfortable and touch-friendly across `public/css/aurora-fx.css`, `public/panel.html`, `public/info.html`, `public/index.html`, and `public/css/forms.css` (bigger navbar and drawer items, 44px+ floating buttons and sheet close button, roomier page padding, cards, typography, forms with 16px inputs to prevent iOS zoom, info sheet, home hero, and footer).
- Admin panel: comfortable mobile layout in `public/css/admin-responsive.css` (larger sidebar tabs, 44px menu button, roomier top bar, cards, KPI tiles, charts, buttons, 16px inputs, sub-tabs, and sign-in card).

## [5.20.1] - 2026-12-24

### Changed
- Reworked mobile responsive styling across the **public website** (`public/css/aurora-fx.css`, `public/panel.html`, `public/info.html`, `public/index.html`, `public/css/forms.css`) for a more compact, better-fitting phone layout: tightened navbar, slide-out drawer, safe-area-aware floating buttons, info sheet, hero section, page headers, cards, grids, forms, tables, and footer spacing.
- Reworked mobile responsive styling across the **admin panel** (`public/css/admin-responsive.css`) to compact the slide-out sidebar, sticky top bar, view headers, sub-tabs, cards, 2-column KPI grid, chart heights, buttons, inputs, AI chat split layout, modals, and sign-in card on smaller screens.

## [5.20.0] - 2026-12-23

### Added
- **Step-by-step thinking** timeline for both **Aurora AI (Admin)** and **Aurora AI (Beta)**: the `Thought for X.Xs` line is now a collapsible `<details>` toggle (`public/js/admin-ai.js`, `public/js/admin-ai-beta.js`, `public/css/admin-feature-widgets.css`) that displays persisted execution steps and any model reasoning returned by OpenRouter.
- Added `extractReasoningText()` to `api/_lib/ai-model.js` (with unit tests in `tests/ai-model.test.mjs`) to capture `reasoning` / `reasoning_details` safely, capped for Firestore storage.
- `api/_lib/handlers/ai-main.js` now saves each tool call step (with timing and failure status), reply generation step, and optional model reasoning; `api/_lib/handlers/ai-beta.js` now saves scope checks, matched knowledge-base sections, live news/form lookup status, reply generation timing, and any returned model reasoning.

## [5.19.1] - 2026-12-23

### Changed
- Improved **Aurora AI (Beta)** response speed by disabling reasoning tokens on OpenRouter requests by default (`reasoning: { enabled: false }` with automatic fallback if a model rejects the parameter), lowering reply and title `max_tokens`, removing the blocking title-generation call from chat startup (`action: 'start'`), and generating new chat titles in parallel with the first reply (`api/_lib/handlers/ai-beta.js`).
- Tightened **Aurora AI (Beta)** scope instructions and welcome note (`public/js/admin-ai-beta.js`) so replies cover only Aurora (the Student Union) and how to use this website, state only known facts concisely, and refuse academic/unrelated topics (e.g., biology), general school information not about the SU, backend internals, and admin panel details.
- Added `scopeRefusal()` in `api/_lib/aurora-knowledge.js` (with unit tests in `tests/ai-beta.test.mjs`) to immediately refuse unambiguous requests about the admin panel, website backend, tech stack, or system prompt without calling the model.

### Fixed
- Stopped `knowledgeForQuery()` from injecting the `ABOUT AURORA` block into every query; it is now included only when the question asks about Aurora, the Student Union, its motto/vision, or contact details, preventing Aurora AI (Beta) from replying with Aurora's About Us when asked about the school.

## [5.19.0] - 2026-12-23

### Added
- Added **Performance (Core Web Vitals)** and **Errors & Server Logs** cards to the Admin Panel **Backend Status** tab (`admin-1277.html`, `public/js/admin-status.js`), with filters for `All`, `Client errors`, `Server errors`, and `Live instance` plus a manual refresh button.
- Added `api/_lib/telemetry-store.js` and the `GET /api/list-admins?view=logs` endpoint (gated by the `status` panel permission) to persist recent client errors, API 5xx/unhandled errors, and AI model failures to Firestore `systemLogs/events` (capped at 80 entries), aggregate Core Web Vitals per route in `systemLogs/vitals`, and expose live in-memory structured logs via `getRecentLogs()`.

## [5.18.2] - 2026-12-23

### Changed
- Converted the cookie consent banner (`public/js/consent.js`) into an acknowledgement-only notice ("Got it" / "明白了") with no opt-out button, and restored always-on pageview analytics (`public/js/analytics.js`) and performance telemetry (`public/js/telemetry.js`).

## [5.18.1] - 2026-12-23

### Fixed
- Fixed broken layout and unstyled navbar/background on `public/404.html` by adding `<base href="/">` (so nested unknown paths resolve shared components and assets from root) along with the shared navbar, mobile drawer, and fixed background video styles.

## [5.18.0] - 2026-12-23

### Added
- Real bilingual 404 page (`public/404.html`) served with HTTP 404 on Firebase Hosting after removing the catch-all rewrite to `index.html`.
- SEO and social metadata: `public/robots.txt`, `public/sitemap.xml`, Open Graph / Twitter Card tags, and JSON-LD `Organization` structured data on `public/index.html`.
- Bilingual cookie and storage consent banner (`public/js/consent.js`) allowing visitors to choose "Essential only" or "Accept all", respected by `public/js/analytics.js` and performance telemetry.
- Client-side Core Web Vitals performance monitoring (LCP, FCP, CLS, INP, TTFB) and global client error tracking (`public/js/telemetry.js`), ingested by `api/pageview.js` with in-memory rate limiting and structured server logs.
- Structured JSON server logging (`api/_lib/logger.js`) with per-request `X-Request-Id` headers, request duration/status logging, and unhandled-error logging in `api/_lib/route.js`.
- AI availability fallback and input token-budget trimming (`api/_lib/ai-model.js`, wired into `ai-beta.js` and `ai-main.js`) so Aurora AI handles context-window limits gracefully and returns a clear unavailable message when the model API is down or unconfigured.
- Public `/api/health` rewrite in `vercel.json` and a scheduled GitHub Actions uptime monitor (`.github/workflows/uptime.yml`) checking both Firebase Hosting and Vercel API health every 30 minutes.
- Static image optimization script (`scripts/optimize-images.mjs` / `npm run optimize-images` using `sharp`), unit tests (`tests/ai-model.test.mjs`, `tests/logger.test.mjs` / `npm test`), and a CI verification workflow (`.github/workflows/ci.yml`).

## [5.17.2] - 2026-12-23

### Fixed
- The navigation bar now caches the signed-in user's display name and avatar in `localStorage` alongside the auth hint, so returning signed-in visitors see their signed-in state immediately on page load before Firebase finishes loading (still verified by `onAuthStateChanged`). `feedbacks.html` also hides the sign-in prompt immediately when the auth hint is true.
- Signing out now clears the cached auth hint and profile immediately.
- Removed live `backdrop-filter: blur(...)` rules from admin panel overlays, modals, cards, sidebar, top bar, scrim, sign-in card, and admin dialogs over the animated background video, keeping the animated background running smoothly without heavy per-frame blur lag when renaming folders or uploading photos.

### Changed
- Optimized admin photo gallery rendering and uploads by caching folder photo counts in a single pass, debouncing gallery cache writes to `localStorage` (and skipping them on folder navigation), and deduplicating upload progress bar DOM updates.

## [5.17.1] - 2026-12-21

### Added
- Photo gallery folders now support separate English (`name`) and optional Chinese (`nameZh`) names across the public gallery (`photos.html`), the admin photo manager (create/rename dialog, folder tree, heading, subfolder cards, move-folder picker search, and activity log), Firestore update rules, and the admin AI `list_gallery_folders` tool.

### Changed
- Both Aurora AI (Admin) and Aurora AI (Beta) now show a two-step progress timeline while replying: `Starting chat…` ticks while the chat/message is created, turns into `Started chat in X.Xs`, then adds a new line `Thinking…` ticking until it turns into `Thought for X.Xs` above the reply.
- Chat start duration (`startMs`) is now sent to the backend and saved alongside the assistant reply so the step timings remain visible after reloading.

## [5.17.0] - 2026-12-21

### Added
- Aurora AI (Beta) now uses the same saved-chat interface as Aurora AI (Admin), with a chat sidebar, New chat button, automatic chat titles, persistent chat history stored in `aiBetaChats`, session caching, preloading on admin sign-in, polling, and server-aware stop handling.
- Assistant replies in Aurora AI (Beta) now also show token speed alongside generation time while keeping rich Markdown rendering, student-facing knowledge lookup, and suggestion chips on the welcome screen.

## [5.16.1] - 2026-12-20

### Fixed
- Fixed a `ReferenceError: adminAccess is not defined` in the admin photo gallery module that blocked folder and photo context menus and setting folder thumbnails by using the injected `can` permission helper.

## [5.16.0] - 2026-12-19

### Added
- Aurora AI (Beta) now renders rich Markdown formatting in assistant replies, including bullet and numbered lists (with nesting), tables with column alignment and horizontal scrolling, clickable Markdown and plain links, clickable email addresses, headings, blockquotes, inline code, fenced code blocks, bold, italic, and strikethrough text.

### Changed
- Updated the Aurora AI (Beta) system prompt and winter-welfare fallback to use structured Markdown (lists, tables, headings, inline code, and links) when it improves clarity.

## [5.15.1] - 2026-12-19

### Added
- Aurora AI (Beta) now provides a grounded fallback for common winter-welfare questions if the language model returns no usable text.

### Changed
- Aurora AI (Beta) now loads only the knowledge sections relevant to the conversation and fetches published news or forms only when the question needs live data, keeping prompts smaller and reducing unnecessary database reads.
- Its scope includes closely related student-life questions that help students understand or use an Aurora service or activity, while retaining the existing privacy and internal-administration boundaries.
- The admin AI assistant is renamed Aurora AI (Admin) and now sits with Aurora AI (Beta) under a new Aurora AI category in the sidebar. Both use the same AI access setting in the Admins tab.

### Fixed
- The beta assistant now accepts text-block model responses, retries empty completions with a larger output budget, and reports a retryable error instead of treating an empty response as a successful answer.

## [5.14.2] - 2026-12-18

### Changed
- The admin portal is reorganised into separate analytics, authentication, activity-log, photo-gallery and dialog modules, leaving the main admin script to coordinate the features.
- Browser and server text helpers are centralised, and the browser HTML template helper escapes interpolated values by default.
- Eleven API routes now use a shared wrapper for HTTP method handling, App Check and optional authentication checks.
- The forms editor dispatches click actions through named handlers, and the AI answer workflow is separated into context loading, agent execution and reply storage.
- The admin stylesheet is split into feature-specific files while retaining the original stylesheet order and rendered styling.

## [5.14.1] - 2026-12-18

### Removed
- Unused styles left over from earlier admin, forms and news layouts, which makes the admin stylesheet about 230 lines shorter. Nothing on screen changes.

## [5.14.0] - 2026-12-18

### Added
- Aurora AI can now publish a news draft and email a published announcement, for admins who have the news write or news send permission. Each action needs your confirmation in a new message before anything happens, and an announcement can still be emailed only once.
- While Aurora AI is working, the Send button becomes a Stop button that ends the reply midway. Anything it already saved stays, and the chat shows that it was stopped.
- Drafts and edits made by Aurora AI now open in a popup, and the chat keeps a View button to open them again.

### Changed
- Sending a message now creates the chat, saves your message and names the chat before the assistant starts thinking, so the chat stays even if you reload the page straight away.

## [5.13.0] - 2026-12-18

### Added
- News announcements support the same text styling as forms: **bold**, *italic*, __underline__, --strikethrough--, ||spoilers||, "- " bullet lists and "> " quotes, on the news page and in news emails.
- The news editor shows a short formatting hint under each announcement box.
- Aurora AI now appears in the activity log of a news draft when it creates or edits one, and its log carries over when the AI edits a published announcement.
- Draft announcements now have an activity log that records when the draft was created, edited and sent as a test. The log moves to the announcement when it is published and is removed when the draft is deleted.

## [5.12.0] - 2026-12-18

### Added
- The AI Assistant shows its profile, "Thinking…", a live timer and a loading animation while it works.
- Each reply from the assistant now ends with the time it took and its speed in tokens per second.
- The assistant can react to your messages with an emoji, such as a heart when you say thanks, and stays silent when you are talking to someone else.
- You can react to other people's and the assistant's messages with an emoji, and click a reaction to take it back.
- Type @ in a chat to mention an admin or Aurora AI. Mentioned admins see a highlighted name and an @ marker on the chat, and a message that mentions Aurora AI is always answered.
- Chats and recent messages are loaded in the background when the admin page opens, so they show at once.

### Changed
- A chat keeps its title once the assistant has named it and the title is no longer changed as the conversation goes on.
- The message box grows as you type and the Send button is now an arrow inside it.
- A new news draft shows its English and Traditional Chinese versions side by side, each one scrollable. The before and after boxes now appear only when something existing was edited.

### Fixed
- The text in the AI message box no longer sits cut off at the bottom of the box.

## [5.11.0] - 2026-12-18

### Added
- The AI Assistant can now edit forms (title, description, thank-you message, response limit, deadline and questions) and news announcements, limited to what the asking admin may already edit.
- Forms that already have responses keep their questions locked; the assistant can only change their text, limit and deadline.
- Edits made by the assistant appear in the forms and news activity logs as Aurora AI, with who asked for them.

### Changed
- Editing a published announcement through the assistant replaces it the same way the News panel does, and never sends an email.

## [5.10.1] - 2026-12-18

### Added
- The AI Assistant shows the Aurora logo and a random greeting with your name, such as "Good Day" or "What's cooking", when you start a new chat.

### Changed
- The chat title is now shown at the top of the AI Assistant instead of the notice about who can read chats and OpenRouter.
- Message times in the AI Assistant now sit at the bottom right of each admin's message.

### Removed
- The Delete chat button and the example prompts in the AI Assistant.

## [5.10.0] - 2026-12-18

### Added
- The AI Assistant now names each chat after what it is about, and updates the name as the conversation goes on.
- When the assistant changes something, the chat shows a before and after box with an arrow between them.

### Changed
- AI Assistant chats now show your own messages and profile picture on the right, and the assistant (with the Aurora logo) and other admins (with their profile pictures) on the left.
- The AI Assistant no longer lists which tools it used.

## [5.9.1] - 2026-12-18

### Changed
- The AI Assistant and the feedback spam check now use the OpenRouter `openrouter/free` model by default, and use the model set in the `AI_MODEL` environment variable on Vercel when there is one.
- The feedback spam check retries with the same model instead of falling back to other paid models.
- The backend status panel lists the optional `AI_MODEL` environment variable.

## [5.9.0] - 2026-12-18

### Added
- AI Assistant panel in the admin portal, with chats shared between admins that show who wrote each message.
- The assistant can look up forms, responses, students, website visits, photo downloads, news, feedback, gallery folders and backend status, and save bilingual news drafts, limited to what the asking admin can already access.
- "AI Assistant" access can be granted to admins in the Admins panel.

## [5.8.2] - 2026-12-18

### Removed
- Leftover code from the removed Support feature: the unused admin support-logs script, its browser and server decryption helpers, and the old `SUPPORT_ENCRYPTION_KEY` handling.
- Unused imports, variables, functions and styles in the admin portal scripts and stylesheet.

## [5.8.1] - 2026-12-18

### Fixed
- The About Us page script (language switch, promo video and avatar preloading) is no longer blocked by the Content Security Policy.
- The Unsubscribe button in news emails no longer fails with "Forbidden origin" when it is pressed.
- News emails that fail because of a temporary problem are now retried automatically up to three times, and any that still fail leave the send open to resume instead of marking it as sent.

## [5.8.0] - 2026-12-17

### Added
- Every new form response has a unique response ID, shown on the thank-you screen, in the confirmation email, in the response view and in the CSV export.
- `scripts/delete-response.mjs` deletes responses and their uploaded files by response ID, and can give older responses an ID.

### Changed
- "Download files" now saves a ZIP with one folder per submitter, including uploaded images.

### Fixed
- The confirmation email now shows text formatting instead of raw symbols such as `**`.

### Removed
- The "Download all files" button in the by-question view.
- The newsletter subscription message on the thank-you screen.

## [5.7.1] - 2026-12-17

### Added
- File upload questions can be restricted to chosen file types, with tick boxes for common image, audio, video and document formats and a box for any other extension.

### Changed
- "Image upload" and "File upload" are now one "File upload" question. Choosing only JPG, PNG or WebP keeps image previews, and existing image questions keep working.
- The separate image and file upload code is combined into one server module and one browser module.

### Fixed
- The "New announcement" button on the News page is no longer stretched to the height of the summary cards.
- Restored a server module that had been deleted by mistake, which stopped form uploads, form submissions and image viewing from loading.

## [5.6.0] - 2026-12-17

### Removed
- Photo download limits. There is no longer a cap per user or for the whole gallery, so photos can be downloaded as often and in as large a number as needed.

## [5.5.1] - 2026-12-17

### Fixed
- Downloading more than 20 photos no longer fails with "Too many downloads in a short time". Large selections are split into ZIP files of up to 20 photos, each saved as soon as it is ready.
- When the per-user download limit is reached mid-download, the page shows a countdown and resumes automatically instead of failing.
- If a download stops partway, the message says how many photos were already saved.

## [5.5.0] - 2026-12-17

### Added
- Downloading photos now opens a progress popup that asks you not to close or refresh the tab, shows a live percentage bar, and says you can switch to other tabs while keeping this one open.
- The browser tab title shows the download percentage, so progress can be followed from another tab.
- The browser asks for confirmation if you try to close or reload the page during a download, and the screen is kept awake while it runs where supported.

### Changed
- The download progress bar now moves smoothly within each photo instead of jumping once per photo.
- The inline progress bar above the gallery is replaced by the popup.

## [5.4.0] - 2026-12-17

### Added
- Gallery downloads now come in the stored photo's full resolution instead of being limited to 3000 pixels wide.
- Download limits: up to 20 photos at a time, 40 per 10 minutes and 60 per day for each user, with daily and monthly caps for the whole gallery.

### Changed
- Downloads are streamed, and the server prepares one photo at a time on each instance, retrying automatically when it is busy.

### Fixed
- Downloading many photos as a ZIP uses much less memory, so phones are less likely to reload or crash the page.
- Large photos are less likely to be cut off on slow connections or to run the server out of memory.

## [5.3.4] - 2026-12-16

### Fixed
- Editing and publishing an announcement no longer wipes its activity log; earlier entries are kept and the new "edited" entry is added after them.
- The "New announcement" button on the News page is back to normal size instead of stretching to the height of the stat cards.

## [5.3.3] - 2026-12-16

### Fixed
- The admin Forms list loads again instead of staying on "Loading forms".
- Activity logs in Forms no longer fail to display.

## [5.3.2] - 2026-12-16

### Changed
- Each response now opens as a clear list of questions and answers instead of a greyed-out copy of the form.
- The response list is easier to read, with each student's name and email together.
- Edit, Responses, Copy link and Activity log sit on one line on every form card.
- Responses, Close form, Reopen form, Revert to draft and Delete draft are now in the top bar of the form editor.

### Removed
- The "How it works for students", "Status" and "History" panels in the form editor.

## [5.3.1] - 2026-12-16

### Changed
- The form builder has cleaner question cards with labelled boxes and no coloured side border.
- The form description and each question's description now have much larger text boxes.
- Question types are now hidden until you press "Add question".

### Fixed
- The question list in the form builder no longer scrolls inside its own small box.

## [5.3.0] - 2026-12-16

### Added
- Forms have a "Group entries" question: admins choose the boxes to fill in (for example name, class and class number) and the minimum and maximum number of people or items.
- Forms have a "File upload" question that accepts any file type. Administrators can download each file, or all of them at once, from Responses. Audio and video are limited to 100 MB and other files to 10 MB.

### Changed
- The form builder has a clearer question picker with icons and descriptions, and colour-coded question cards.

## [5.2.0] - 2026-12-16

### Added
- Administrators can add an admin by email before that person has ever signed in. They get access the first time they sign in with Google.
- Several admins can be added at once, up to 20. Each email becomes a removable chip, and pasting a list adds them all.

## [5.1.2] - 2026-12-15

### Fixed
- The admin page loads again. Its access script had been replaced by server code that browsers cannot run, which stopped the page from starting and also broke the Admins tab and the offline admin script. The browser and server parts are now separate files, `admin-panels.js` and `admin-claims.js`, so they can no longer be mixed up.

## [5.1.1] - 2026-12-15

### Fixed
- The Feedback page now works again: the "Sign in with school account" button hides once you are signed in and Submit Feedback becomes available. The page script had been blocked by the site's security policy because its hash was out of date.
- The Disclaimer and Photos pages show their content again. Their reveal scripts had been blocked for the same reason, which left the content invisible.
- The SU promotion video now shows a message and lets you try again if the video cannot be loaded, instead of leaving a blank player.

## [5.1.0] - 2026-12-15

### Added
- A daily cleanup now deletes personal data 12 months after it was collected, so the retention periods in the Disclaimer are enforced automatically. It covers website analytics, feedback, photo-download records, administrator activity logs, news read and delivery records, and form responses with their uploaded images 12 months after the form closes. It runs from `vercel.json` at 03:00 Hong Kong time and needs `CRON_SECRET` set in Vercel.

### Changed
- Website analytics are now kept for 12 months instead of 6, and the Disclaimer says so in English and Chinese.
- The Disclaimer now states that news delivery and read records are kept for 12 months, separately from subscription records.

## [5.0.0] - 2026-12-15

### Changed
- The Disclaimer (English and Chinese) now has a Personal Data Collection Statement that lists what is collected, why, who can access it and which outside services receive it, with a note that feedback titles and descriptions are sent to OpenRouter for a spam check.
- The Disclaimer now sets fixed retention periods for each kind of personal data and explains how to ask for access to, correction of or earlier deletion of your data, including the reply time, the contact point and the right to complain to the Privacy Commissioner.
- The feedback form notice now says feedback is checked for spam by an AI service and links to the Personal Data Collection Statement.
- Photo downloads now say records are kept for 12 months instead of permanently. The download notice has a new version, so everyone is asked to accept it again.

### Removed
- The Support Us button, counter and short link, the Supporters tab and its permissions in the admin portal, the support logs, and the `api/support.js` function. Existing support data is no longer readable by the site; delete the `supporters`, `supporterIpCooldowns`, `supportLogs` collections and the `counters/supportCounter` document in Firestore, and the `SUPPORT_ENCRYPTION_KEY` variable in Vercel. Deploy `firestore.rules` together with this release.
- The security audit's priority-findings paragraph and the promise to set retention policies later from the Disclaimer.

## [4.2.0] - 2026-12-15

### Added
- Photos can be moved to another folder in the Photo Gallery, by dragging them onto a folder or with "Move to…". Deploy `firestore.rules` together with this release.
- Folder thumbnails are shown in the folder list, on subfolder cards and beside the open folder’s name.
- Dragging files into the Photo Gallery now turns the whole screen into the drop area.

### Removed
- The drag and drop box and the "No photos directly in this folder" message.

## [4.1.0] - 2026-12-15

### Added
- The Admins tab shows each admin's Google profile picture, or their initial if there is none.

## [4.0.1] - 2026-12-15

### Changed
- The Admins tab has a clearer admin list, and adding or editing an admin now opens in a popup with switches for panels and toggles for actions.

### Fixed
- Admins no longer see Edit, send, delete or upload controls for actions they were not given.
- Admins without response access can open a form's activity log again.

### Security
- Form images, the admin view of the gallery, form and photo activity log entries, folder and photo changes and the support counter now require the matching permission.
- Removing or changing an admin now ends their direct database access at once. Deploy `firestore.rules` together with this release.

## [4.0.0] - 2026-12-15

### Added
- Administrators can add, edit and remove admins from the Admins tab, choosing which panels each admin can see and what they may do in them (for example upload, delete, publish or send).
- The Admins tab has an Activity log that records every admin added, changed or removed, including changes made with the offline script.

### Changed
- `scripts/set-admin-claims.js` now only grants or revokes the administrator permission, which shows every admin panel and allows managing admins. Each run is recorded in the activity log.
- Admins without the administrator permission see only their assigned panels, and the buttons for actions they cannot do are hidden.

### Security
- Panel and action permissions are enforced in `firestore.rules` and the photo, news and status APIs, not only in the page.
- Removing or changing an admin signs them out of the API straight away.
- **Migration:** deploy `firestore.rules`, then run `node scripts/set-admin-claims.js <email>` for every existing admin. Admins granted before this version have no panels until then.

## [3.14.0] - 2026-12-13

### Added
- The admin Site Analytics tab now tracks visits and time spent on the Forms pages, shown together as "Forms" in the charts and page activity logs.

## [3.13.0] - 2026-12-13

### Added
- Form submissions now appear in the admin Forms activity log, including ones sent before this update, with the student's name, email and time.
- Each form's own activity log also lists who submitted it.
- The Forms tab has an "Activity log" button, and the log can be filtered to submissions or admin actions.

## [3.12.0] - 2026-12-13

### Added
- The admin News tab shows a graph of subscribers and new subscribers over time.
- The admin Photo Downloads tab shows a graph of photos downloaded and download button presses over time.
- Each announcement and draft has a "Send me a test" button that emails it only to you, with [TEST] in the subject.
- Global search (Ctrl+K or Cmd+K) in the admin console finds students, news, forms and photos and jumps to them.

## [3.11.2] - 2026-12-13

### Changed
- News articles are now marked as read automatically when a signed-in visitor opens the News tab, so the "Mark as read" and "Read" buttons have been removed.
- The privacy notice shown when supporting Aurora is now shorter and uses plainer wording in English and Chinese.

## [3.11.1] - 2026-12-13

### Changed
- API route checks on the Backend Status page now show as Degraded only above 3000 ms, so ordinary cold starts are no longer flagged.