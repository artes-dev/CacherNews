<p align="center">
  <img src="play-store-assets/feature-graphic.png" width="780" alt="CacherNews — Read Hacker News anywhere, even at 35,000 feet. Offline-first Hacker News reader for Android.">
</p>

<h1 align="center">CacherNews</h1>

<p align="center">
  <strong>Read Hacker News anywhere—even at 35,000 feet.</strong><br>
  An offline-first Hacker News reader for Android built by <strong>Artes Development LLC</strong> for flights, commutes, spotty connections, and foldables.
</p>

<p align="center">
  <a href="https://play.google.com/store/apps/details?id=com.cachernews.app"><strong>Get it on Google Play</strong></a> ·
  <a href="https://github.com/artes-dev/CacherNews/releases">Releases (v1.1.0)</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#why-cachernews">Features</a> ·
  <a href="#technical-reference">Technical Reference</a>
</p>

---

Most Hacker News apps break the moment your train goes underground or your plane door closes. **CacherNews** is built offline-first from day one: while online, it automatically caches the latest 100 threads, comments, and linked articles in the background—and tapping **Go Offline** before a flight lets you batch-download up to 500 stories and articles in one tap.

Browse live websites when connected, read clean offline articles with cached images when disconnected, search everything in milliseconds, and upvote or write replies offline while CacherNews syncs your queued actions automatically when you reconnect.

---

## Screenshots

<table>
  <tr>
    <td align="center" width="33%">
      <img src="play-store-assets/phone-screenshots/01-feed-flight-sync-light.png" width="250" alt="CacherNews v1.1.0 Top Feed with Flight Sync completed, green and red story card cache dots, and estimated read times"><br>
      <sub><b>Flight Sync &amp; Cache Status Dots</b><br>See offline-ready threads &amp; articles at a glance</sub>
    </td>
    <td align="center" width="33%">
      <img src="play-store-assets/phone-screenshots/02-offline-status-sheet.png" width="250" alt="CacherNews Manual Offline Mode status sheet showing 100 cached threads, 13,854 comments, 83 articles, and Outbox Queue"><br>
      <sub><b>Live Cache &amp; Offline Mode</b><br>Disk usage, Outbox &amp; one-tap Manual Offline</sub>
    </td>
    <td align="center" width="33%">
      <img src="play-store-assets/phone-screenshots/03-comments-thread-light.png" width="250" alt="CacherNews nested comment thread with color-coded depth bars, links, and Cached badge"><br>
      <sub><b>Nested Comment Trees</b><br>Color-coded depth bars &amp; jump navigation</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <img src="play-store-assets/phone-screenshots/04-offline-reader-light.png" width="250" alt="CacherNews distraction-free offline article reader with locally cached hero image and clean serif typography"><br>
      <sub><b>Offline Article Reader</b><br>Clean editorial reading with cached images</sub>
    </td>
    <td align="center" width="33%">
      <img src="play-store-assets/phone-screenshots/06-fts5-search-offline.png" width="250" alt="CacherNews instant offline full-text search across stories, comments, and articles"><br>
      <sub><b>Instant Offline Search</b><br>Search stories, comments &amp; full articles</sub>
    </td>
    <td align="center" width="33%">
      <img src="play-store-assets/phone-screenshots/07-themes-settings-dark.png" width="250" alt="CacherNews Dark mode Appearance & Theme settings with Light, Sepia, Dark, OLED Black, System, and 4 accent colors"><br>
      <sub><b>5 Themes &amp; 4 Accent Palettes</b><br>Light, Sepia, Dark, OLED Black &amp; System</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="play-store-assets/tablet-foldable-screenshots/01-foldable-dual-pane-dark.png" width="520" alt="CacherNews v1.1.0 unfolded foldable dual-pane master-detail layout in Dark theme with collapsible Full/Stories toggle and story cache dots"><br>
  <sub><b>Built for Foldables &amp; Tablets:</b> Adaptive dual-pane layout with hinge-safe gutter &amp; collapsible <b>Full / Stories</b> toggle</sub>
</p>

<details>
<summary>More screenshots (Live Typography Controls &amp; Dark Mode Offline Reader)</summary>
<br>
<table>
  <tr>
    <td align="center" width="50%">
      <img src="play-store-assets/phone-screenshots/05-reader-typography.png" width="250" alt="Typography & Reading popover with XS-XXL scaling, Sans/Serif/Mono fonts, and line spacing"><br>
      <sub><b>Live Typography Popover</b><br>XS–XXL scale, Sans / Serif / Mono &amp; line spacing</sub>
    </td>
    <td align="center" width="50%">
      <img src="play-store-assets/phone-screenshots/08-reader-dark.png" width="250" alt="Offline article reader in low-glare Dark theme with cached hero image"><br>
      <sub><b>Dark Mode Offline Reader</b><br>Low-glare slate, cached images &amp; crisp links</sub>
    </td>
  </tr>
</table>
</details>

---

## Why CacherNews?

- **Automatic Rolling Cache (Threads + Articles):** While online, CacherNews quietly caches your latest `50`, `100`, or `200` threads, complete comment trees, and linked articles in the background so opening the app underground or in Airplane Mode opens straight into your feed—never a spinner or blank screen.
- **One-Tap Flight Sync (`100` / `200` / `500` threads):** Tap **Go Offline** before boarding a flight. CacherNews batch-downloads stories, nested comment trees, and readable versions of linked web pages (including GitHub READMEs, ArXiv abstracts, PDFs, and YouTube metadata)—with live progress, Pause/Resume, Cancel, and Retry Failed controls.
- **Glanceable Status &amp; Story Cache Dots:**
  - **Top bar dot:** **Green** when online (live sites open in WebView and background caching runs); **Red** when offline (serves cached Reader / Raw HTML and queues votes &amp; replies). Tap anytime to inspect cache stats, disk size, or toggle **Manual Offline Mode**.
  - **Story card dots:** **Green** = comments &amp; article cached; **Amber** = comments cached, article pending; **Red** = article failed (tap to inspect or retry); **Gray** = not cached yet.
- **Live WebView Online, Clean Reader Offline:** Browse full live websites in an integrated WebView while online, and read distraction-free extracted articles (with cached images and a Raw HTML fallback) whenever you're offline—complete with `XS`–`XXL` text scaling, *Sans / Serif / Mono* fonts, and line-spacing controls.
- **Vote &amp; Reply Without Signal:** Sign in with your Hacker News account and upvote or write replies completely offline. Pending actions show right inside the thread (`Queued • Will post when online`), can be edited or deleted anytime in the **Outbox Manager**, and post automatically in order once you reconnect (or only on Wi-Fi, if you prefer).
- **Instant Full-Text Offline Search:** Search across cached story titles, every comment body, and downloaded article text in milliseconds—even in Airplane Mode—with optional online Algolia search when connected.
- **Foldable &amp; Tablet Ready:** Automatically switches from single-column phone navigation to a dual-pane feed + thread view on unfolded foldables and tablets, with a hinge-safe center gutter and a one-tap **Full / Stories** toggle to collapse the left story list for full-width reading. Folding or unfolding keeps your current story, scroll position, and in-progress reply intact.
- **5 Themes &amp; 4 Accent Colors:** Warm paper **Light** (default), book-ink **Sepia**, low-glare **Dark**, true `#000000` **OLED Black**, or **System**, paired with *HN Vermilion*, *Terracotta*, *Editorial Indigo*, or *Forest Emerald*.

---

## Getting Started

1. **Install CacherNews** from [Google Play](https://play.google.com/store/apps/details?id=com.cachernews.app) or download the latest APK from [GitHub Releases](https://github.com/artes-dev/CacherNews/releases).
2. **Open the app:** Review the quick Welcome &amp; Dot Legend guide—your Top feed, comments, and articles begin caching automatically.
3. **Prepare for offline travel:** Pick `100`, `200`, or `500` in the **Flight Sync** bar and tap **Go Offline** before losing signal.
4. **Optional:** Sign in under **Settings → Connection &amp; Account** to enable offline-queued upvotes and comment replies.

### Privacy &amp; No Middleman Servers

CacherNews runs **no backend servers**, **no ads**, and **no tracking or analytics**. It communicates directly from your phone to public Hacker News APIs (Algolia HN API &amp; Firebase HN API), `news.ycombinator.com` (only if you sign in, vote, or reply), and the external article URLs you choose to cache offline. Your HN session is stored locally on-device using Android Keystore-backed `expo-secure-store` with cloud backup disabled.

---

---

# Technical Reference

> Everything below is for Android / React Native engineers, contributors, and reviewers.

## Architecture Overview

CacherNews is built with **TypeScript (`strict: true`)**, **Expo SDK 58**, **Expo Router (typed routes)**, **SQLite (WAL + FTS5)**, and **Zustand**.

```text
BOOT GATE (app/_layout.tsx)
  initDb() -> PRAGMAs (WAL, FK, busy_timeout) -> runMigrations() -> runCrashRecovery()
    -> hydrate settingsStore / sessionStore / navigationStore / syncStore
    -> render UI strictly from local SQLite (zero-crash cold start in Airplane Mode)

DATA & SYNC LAYER (src/)
  ┌────────────────────────┐      ┌──────────────────────────────────────────────┐
  │ Algolia HN API (fast)  │─────▶│ rollingSync.ts  (threads + auto articles)    │
  │ Firebase HN API (fb)   │─────▶│ flightSync.ts   (2-phase durable job engine) │
  └────────────────────────┘      │ articleExtractor.ts (htmlparser2 + domutils) │
                                  └──────────────────────┬───────────────────────┘
                                                         ▼
                                  ┌──────────────────────────────────────────────┐
                                  │ SQLite WAL + 3x FTS5 (porter unicode61)      │
                                  │   expo-sqlite (Android) | node:sqlite (test) │
                                  │   eventBus -> useDbSubscription() -> UI      │
                                  └──────────────────────┬───────────────────────┘
                                                         ▲
  ┌────────────────────────┐      ┌──────────────────────┴───────────────────────┐
  │ news.ycombinator.com   │◀─────│ outboxFlusher.ts (FIFO, NetInfo reconnect,   │
  │ (hmac/auth scrape)     │      │   exponential backoff, temp-ID reconcile)    │
  └────────────────────────┘      └──────────────────────────────────────────────┘
```

### Core Engineering Highlights

- **Strict Sequential Boot &amp; Crash Recovery (`src/db/migrations.ts`, `app/_layout.tsx`):**
  - Startup PRAGMAs: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `temp_store = MEMORY`, `busy_timeout = 5000`.
  - `runCrashRecovery()` resets any interrupted `sync_jobs` (`running` → `paused`) and `outbox_queue` rows (`processing` → `pending`) inside a transaction on launch so killed background jobs resume cleanly.
- **Relational + FTS5 Schema (`CURRENT_SCHEMA_VERSION = 1`):**
  - **12 tables:** `kv_meta`, `stories`, `feed_items`, `comments`, `articles`, `bookmarks`, `hidden_stories`, `users`, `outbox_queue`, `sync_jobs`, `sync_job_items`, `sync_logs`.
  - **3 FTS5 virtual tables** (`tokenize = 'porter unicode61'`): `fts_stories` (`title`, `domain`, `author`, `text`), `fts_comments` (`story_id UNINDEXED`, `author`, `plain_text`), `fts_articles` (`title`, `url`, `plain_text`).
  - Dual `DbExecutor` adapter (`expo-sqlite` on Android, built-in `node:sqlite` in Vitest) lets the full database, migration, FTS5, sync, and outbox suites run natively in Node without an emulator.
- **Automatic Rolling Cache (`src/sync/rollingSync.ts`):**
  - Keeps `50` / `100` / `200` threads (default `100`) and linked articles fresh via Algolia primary fetch with automatic Firebase tree fallback, `last_synced_descendants` delta skipping, bounded concurrency (`6`), batched DB writes (`12`), and unbookmarked cache pruning.
- **Two-Phase Flight Sync &amp; Article Extractor (`src/sync/flightSync.ts`, `src/sync/articleExtractor.ts`):**
  - **Phase 1:** Fetches story metadata and complete nested comment trees (`100` | `200` | `500`), persisting per-item state in `sync_job_items`.
  - **Phase 2:** Downloads linked external webpages with bounded concurrency (`6`), per-item abort/deadline controller (`runWithItemDeadline`), streaming byte-cap enforcement, storage cap enforcement, optional local image caching, and specialized extractors for GitHub repository `README.md`, ArXiv abstracts, PDFs, and YouTube metadata.
  - Readability-style HTML extraction via `htmlparser2` + `domutils`, stripping boilerplate tags/classes and enforcing a strict `SAFE_URI_ALLOWLIST` (`https:`, `http:`, `mailto:`, `file:`, `#`, `/`, `data:image/`).
- **Online WebView + Offline Reader (`src/components/ReaderView.tsx`):**
  - Renders live websites directly in `react-native-webview` when online while auto-caching articles in the background; seamlessly serves extracted **Reader** view (with locally cached images and typography scaling) or **Raw HTML** when offline.
- **Optimistic Outbox Queue (`src/sync/outboxFlusher.ts`):**
  - Enqueues offline upvotes and replies into `outbox_queue` and applies optimistic local state immediately (using monotonic negative temporary comment IDs `-Date.now()`).
  - Flushes FIFO on `NetInfo` reconnect (respecting `outboxWifiOnly` and `manualOfflineMode`), scraping fresh `hmac`/`auth` tokens from HN before posting, reconciling temporary negative IDs to server IDs, and retrying transient failures with capped exponential backoff (`min(300_000 ms, 2^attempts * 5000 ms)`, `MAX_OUTBOX_ATTEMPTS = 5`).
- **Foldable &amp; Adaptive Layout (`src/hooks/useFoldableLayout.ts`, `src/components/SplitLayout.tsx`, `plugins/withFoldableAndroid.ts`):**
  - `< 600dp`: Compact stack navigation.
  - `>= 600dp`: Dual-pane master-detail (`35/65`, `40/60`, `45/55`) with a collapsible **Full / Stories** left-pane toggle and centered `24dp` crease-safe gutter when `expo-hinge` detects an active hinge.
  - `>= 840dp`: Optional Side-by-Side Article + Comments view.
  - `withFoldableAndroid.ts` configures `android:resizeableActivity="true"` and `android:configChanges="keyboard|keyboardHidden|orientation|screenSize|screenLayout|smallestScreenSize|uiMode|density"` so fold/unfold preserves selected story, scroll position, and `draftComments`.

---

## Repository Layout

```text
CacherNews/
├── app/                              # Expo Router screens (typed routes)
│   ├── _layout.tsx                   # Root providers, boot hydration gate, NetInfo/AppState listeners, OnboardingModal, StatusSheet & ToastBanner
│   ├── index.tsx                     # Redirects to /feed
│   ├── feed.tsx                      # Feeds (Top, New, Best, Ask, Show, Jobs, Saved, Offline Articles), FlightSyncBar, SplitLayout
│   ├── item/[id].tsx                 # Thread & Comments viewer + StoryDetailPane + Full/Stories toggle + Reply Composer
│   ├── reader/[id].tsx               # Live WebView / Offline Article Reader screen
│   ├── outbox.tsx                    # Outbox Queue Manager (Edit / Retry / Discard)
│   ├── search.tsx                    # SQLite FTS5 offline search + Algolia online search
│   ├── user/[id].tsx                 # Cached HN user profile & submissions
│   └── settings.tsx                  # 7-category Settings panel (two-pane on >=600dp)
├── plugins/
│   ├── withAndroidReleaseSigning.ts  # Expo config plugin wiring release upload keystore signing
│   └── withFoldableAndroid.ts        # Expo config plugin setting resizeableActivity & configChanges
├── play-store-assets/
│   ├── app-icon-512.png              # Google Play Store app icon (512x512, 24-bit RGB PNG)
│   ├── feature-graphic.png           # Google Play Store feature graphic (1024x500, 24-bit RGB PNG)
│   ├── listing-copy.md               # Paste-ready Google Play Store title, descriptions & metadata
│   ├── phone-screenshots/            # 8 Google Play phone screenshots (1080x1920, 24-bit RGB PNG)
│   └── tablet-foldable-screenshots/  # Unfolded foldable dual-pane screenshot (1800x2200, 24-bit RGB PNG)
├── src/
│   ├── api/                          # Algolia, Firebase, and HN Web (login/vote/reply) clients
│   ├── components/                   # StatusDot, StatusSheet, OnboardingModal, FlightSyncBar, StoryCard, CommentTree, CommentHtml, ReaderView, TypographyPopover, SplitLayout, ToastBanner
│   ├── db/                           # DbExecutor, expo-sqlite & node:sqlite adapters, migrations (WAL + FTS5), eventBus, repositories
│   ├── hooks/                        # useNetworkStatus, useFoldableLayout, useTheme, useTypography, useSyncProgress, useDbSubscription
│   ├── store/                        # Zustand stores (settingsStore, sessionStore, navigationStore, syncStore)
│   ├── sync/                         # rollingSync, articleExtractor, flightSync, outboxFlusher, backgroundTask
│   ├── theme/                        # 5 theme palettes, 4 accent palettes & typography metrics
│   └── utils/                        # HTML parser, URL normalizer, concurrency pool, FileStorageAdapter, formatters
└── __tests__/                        # Vitest unit, integration & regression test suite (using node:sqlite)
```

---

## Prerequisites &amp; Environment

- **Node.js:** `v26.x` (compatible with Expo SDK 58 and built-in `node:sqlite`)
- **Java:** OpenJDK 21–26 (Gradle 9.4.1 supports up to Java 26; if your system default is Java 27+, point `JAVA_HOME` at JDK 21/25, e.g. Android Studio's bundled JBR)
- **Android SDK:** Set `ANDROID_HOME` and `ANDROID_SDK_ROOT` explicitly if your environment defaults to an incomplete SDK path:
  ```bash
  export ANDROID_HOME="$HOME/Android/Sdk"
  export ANDROID_SDK_ROOT="$HOME/Android/Sdk"
  export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
  ```

---

## Setup, Build &amp; Verification Commands

```bash
# 1. Install dependencies
npm ci

# 2. TypeScript check
npm run typecheck

# 3. Run Vitest unit, integration & regression tests (uses node:sqlite)
npm test

# 4. Export Android JS bundle
npm run export:android

# 5. Prebuild native Android project (verifies foldable manifest & signing plugins)
ANDROID_HOME="$HOME/Android/Sdk" npx expo prebuild --platform android --clean
```

Verify `android/app/src/main/AndroidManifest.xml` includes:
- `android:resizeableActivity="true"`
- `android:configChanges="keyboard|keyboardHidden|orientation|screenSize|screenLayout|smallestScreenSize|uiMode|density"`

---

## Running on Android Emulator &amp; Testing Foldables

1. **Start an Android Emulator:**
   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" "$ANDROID_HOME/emulator/emulator" -avd Medium_Phone_API_37.0 -no-snapshot-load &
   adb wait-for-device
   ```

2. **Build &amp; Run Standalone Bundled Release APK** (recommended for cold-start Airplane Mode verification without a Metro server):
   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" ANDROID_SDK_ROOT="$HOME/Android/Sdk" npx expo run:android --variant release --no-bundler
   ```
   Or for live development with Metro:
   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" ANDROID_SDK_ROOT="$HOME/Android/Sdk" npx expo run:android
   ```

3. **Simulate Foldable Unfold / Wide Layout via ADB:**
   ```bash
   # Compact phone
   adb shell wm size reset

   # Unfolded foldable dual-pane (>= 600dp wide)
   adb shell wm size 1800x2200
   adb shell wm density 420
   ```

4. **Test Cold-Start Airplane Mode &amp; FIFO Outbox Flush:**
   ```bash
   adb shell cmd connectivity airplane-mode enable
   adb shell am force-stop com.cachernews.app
   adb shell am start -n com.cachernews.app/.MainActivity

   # Re-enable connectivity to verify automatic outbox flushing
   adb shell cmd connectivity airplane-mode disable
   ```

---

## CI/CD Releases &amp; Google Play Store Deployment

Two GitHub Actions workflows automate release builds and Google Play production uploads:

1. **Release Android (APK &amp; AAB)** (`.github/workflows/release-android.yml`)
   - **Triggers:** Pushing a version tag (`v*`, e.g. `v1.1.0`) or manual `workflow_dispatch`.
   - **Behavior:** Runs `npm run typecheck` and `npm test`, prebuilds Android with `APP_VERSION` and `ANDROID_VERSION_CODE`, builds signed release `.apk` and `.aab` artifacts (plus `SHA256SUMS.txt` and R8 `mapping.txt`), and publishes a GitHub Release.
2. **Deploy AAB to Google Play (Production)** (`.github/workflows/deploy-play-store.yml`)
   - **Triggers:** Automatically via `workflow_run` when `Release Android (APK & AAB)` succeeds on a stable `v*` tag (excluding prereleases containing `-`), or manually via `workflow_dispatch`.
   - **Behavior:** Verifies the `.aab` is signed with a release upload certificate (rejecting debug-signed bundles), generates Play Store release notes from the GitHub Release body, and uploads the `.aab` + `mapping.txt` to Google Play's `production` track via `r0adkll/upload-google-play@v1`.

### Required GitHub Repository Secrets

Configure under **Settings → Secrets and variables → Actions**:

| Secret | Used By | Description |
| --- | --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Release &amp; Play Deploy | Base64-encoded Android upload keystore: `base64 -w 0 upload-keystore.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | Release &amp; Play Deploy | Keystore password |
| `ANDROID_KEY_ALIAS` | Release &amp; Play Deploy | Upload key alias |
| `ANDROID_KEY_PASSWORD` | Release &amp; Play Deploy | Upload key password |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Play Deploy | Google Cloud Service Account JSON key granted **Release Manager** permissions in Google Play Console |

Optional repository variable:
- `ANDROID_VERSION_CODE_OFFSET`: Non-negative integer added to `github.run_number` when computing default `versionCode` values.

> **First-Time Play Store Note:** Google Play Console requires the initial `.aab` for a brand-new application ID (`com.cachernews.app`) to be uploaded once manually in Play Console before automated API uploads to the `production` track succeed. While the listing is still in draft state, use `workflow_dispatch` with `release_status: draft`.
