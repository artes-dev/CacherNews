# CacherNews

**CacherNews** is an offline-first Hacker News (`news.ycombinator.com`) Android reader built with **TypeScript (`strict: true`)**, **Expo SDK 58**, **Expo Router**, **SQLite (WAL + FTS5)**, and **Zustand**—engineered from the ground up for flights, commutes, foldables, and extended periods without internet access.

---

## Key Features

- **Zero-Crash Offline Launch**: Strict sequential boot gate (`initDb()` → settings/session/navigation/sync hydration) renders immediately from local SQLite in Airplane Mode with no blank screens.
- **Always-On Rolling Cache**: Automatically caches the latest `50` / `100` / `200` threads (default `100`) and full comment trees using Algolia HN API as the primary fast path with automatic Firebase HN API fallback, smart delta checks (`last_synced_descendants`), bounded concurrency (`6`), and unbookmarked pruning.
- **One-Tap Flight Sync (`100` | `200` | `500`)**:
  - **Phase 1**: Downloads stories, metadata, and complete comment trees.
  - **Phase 2**: Downloads linked external webpages with bounded concurrency, per-URL timeout, streaming byte-cap enforcement, Readability-style HTML extraction, optional local image caching, and specialized handlers for PDFs, GitHub repositories (`README.md`), ArXiv abstracts, and YouTube metadata.
  - Persists job & per-item progress in SQLite (`sync_jobs`, `sync_job_items`) for **Pause / Resume / Cancel / Retry Failed** and storage cap enforcement.
- **Offline Voting & Commenting Outbox Queue**:
  - Applies upvotes and replies optimistically in SQLite (`"Queued • Will post when online"` pill with **Edit** / **Delete**).
  - Auto-flushes FIFO via `NetInfo` reconnect (respecting `Wi-Fi only` mode), scraping fresh `hmac`/`auth` tokens before posting, reconciling temporary negative IDs to real server IDs, and retaining failed items with explicit error messages in **Outbox Manager**.
- **Persistent Green / Red Status Dot & Connection Sheet**: Real-time `#16A34A` / `#DC2626` dot (with animated pulse ring during sync/flush) across screens; tapping opens network status, cache counts/disk usage, last sync timestamp, outbox counts, and **Manual Offline Mode**.
- **Instant SQLite FTS5 Search**: Full-text search across cached story titles, comment bodies, and downloaded article plain text, with optional online Algolia Search augmentation.
- **Foldable-First Adaptive Layout**:
  - Compact (`<600dp`): Stack navigation.
  - Expanded (`>=600dp`): Dual-pane master-detail (`35/65`, `40/60`, `45/55`) with active Android hinge/crease-safe gutter via `expo-hinge`.
  - Wide (`>=840dp`): Optional **Side-by-Side** Article + Comments view.
  - Configured with `android:resizeableActivity="true"` and `android:configChanges` so folding/unfolding preserves selected story, scroll position, and in-progress `draftComments`.
- **Themes, Typography & 7-Category Settings**:
  - Default **Light** mode (`#FAF9F7` / `#FFFFFF` / `#FF6600`) plus **Sepia**, **Dark**, **OLED Black** (`#000000`), and **System**.
  - System-wide typography scale (`80%`–`160%` / `XS`–`XXL`), Sans/Serif/Mono Reader fonts, line height controls, and live preview box.

---

## Repository Layout

```text
cachernews/
├── app/                          # Expo Router screens (typed routes)
│   ├── _layout.tsx               # Root providers, boot hydration gate, NetInfo/AppState listeners, StatusSheet & ToastBanner
│   ├── index.tsx                 # Redirects to /feed
│   ├── feed.tsx                  # Feeds (Top, New, Best, Ask, Show, Jobs, Saved, Offline Articles), FlightSyncBar, SplitLayout
│   ├── item/[id].tsx             # Thread & Comments viewer + StoryDetailPane + Reply Composer
│   ├── reader/[id].tsx           # Offline Article Reader screen
│   ├── outbox.tsx                # Outbox Queue Manager (Edit / Retry / Discard)
│   ├── search.tsx                # SQLite FTS5 offline search + Algolia online search
│   ├── user/[id].tsx             # Cached HN user profile & submissions
│   └── settings.tsx              # 7-category Settings panel (two-pane on >=600dp)
├── plugins/
│   ├── withAndroidReleaseSigning.ts # Expo config plugin wiring release upload keystore signing
│   └── withFoldableAndroid.ts       # Expo config plugin setting resizeableActivity & configChanges
├── src/
│   ├── api/                      # Algolia, Firebase, and HN Web (login/vote/reply) clients
│   ├── components/               # StatusDot, StatusSheet, FlightSyncBar, StoryCard, CommentTree, CommentHtml, ReaderView, TypographyPopover, SplitLayout, ToastBanner
│   ├── db/                       # DbExecutor, expo-sqlite & node:sqlite adapters, migrations (WAL + FTS5), eventBus, repositories
│   ├── hooks/                    # useNetworkStatus, useFoldableLayout, useTheme, useTypography, useSyncProgress, useDbSubscription
│   ├── store/                    # Zustand stores (settingsStore, sessionStore, navigationStore, syncStore)
│   ├── sync/                     # rollingSync, articleExtractor, flightSync, outboxFlusher, backgroundTask
│   ├── theme/                    # Color palettes & typography metrics
│   └── utils/                    # HTML parser, URL normalizer, concurrency pool, FileStorageAdapter, formatters
└── __tests__/                    # Vitest unit & integration test suite (using node:sqlite)
```

---

## Prerequisites & Android SDK Note

- **Node.js**: `v26.x` (or LTS compatible with Expo SDK 58)
- **Java**: OpenJDK 21
- **Android SDK**:
  > **IMPORTANT**: On environments where the default `ANDROID_HOME` points to an incomplete directory (e.g., `/opt/android-sdk`), explicitly set:
  > ```bash
  > export ANDROID_HOME="$HOME/Android/Sdk"
  > export ANDROID_SDK_ROOT="$HOME/Android/Sdk"
  > export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
  > ```

---

## Setup, Build & Verification Commands

### 1. Install Dependencies
```bash
npm install
```

### 2. TypeScript Check
```bash
npx tsc --noEmit
```

### 3. Run Unit & Integration Tests
```bash
npx vitest run
```

### 4. Export Android JS Bundle
```bash
npx expo export --platform android
```

### 5. Prebuild Native Android Project (Foldable Manifest Verification)
```bash
ANDROID_HOME="$HOME/Android/Sdk" npx expo prebuild --platform android --clean
```
Verify `android/app/src/main/AndroidManifest.xml` includes:
- `android:resizeableActivity="true"`
- `android:configChanges="keyboard|keyboardHidden|orientation|screenSize|screenLayout|smallestScreenSize|uiMode|density"`

---

## Running on Android Emulator & Foldables

1. **Start an Android Emulator** (e.g., `Medium_Phone_API_36.1`):
   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" "$ANDROID_HOME/emulator/emulator" -avd Medium_Phone_API_36.1 -no-snapshot-load &
   adb wait-for-device
   ```

2. **Build & Run Standalone Bundled Release APK** (recommended for cold-start Airplane Mode testing without a Metro server):
   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" ANDROID_SDK_ROOT="$HOME/Android/Sdk" npx expo run:android --variant release
   ```
   Or for development with Metro:
   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" ANDROID_SDK_ROOT="$HOME/Android/Sdk" npx expo run:android
   ```

3. **Simulate Foldable Unfold / Wide Layout via ADB**:
   ```bash
   # Compact phone (~411dp width)
   adb shell wm size reset

   # Unfolded foldable (>= 600dp / >= 840dp width depending on density)
   adb shell wm size 1800x2200
   ```

4. **Test Cold-Start Airplane Mode**:
   ```bash
   adb shell cmd connectivity airplane-mode enable
   adb shell am force-stop com.cachernews.app
   adb shell am start -n com.cachernews.app/.MainActivity
   ```
   Re-enable connectivity to verify automatic FIFO outbox flushing:
   ```bash
   adb shell cmd connectivity airplane-mode disable
   ```

---

## CI/CD Releases & Google Play Store Deployment

Two GitHub Actions workflows handle Android release packaging and Google Play production deployment:

1. **Release Android (APK & AAB)** (`.github/workflows/release-android.yml`)
   - **Triggers**: Pushing a version tag (`v*`, e.g. `v1.0.0`) or manual `workflow_dispatch`.
   - **Behavior**: Runs `npm run typecheck` and `npm test`, prebuilds the Android project with `APP_VERSION` and `ANDROID_VERSION_CODE`, builds signed release `.apk` and `.aab` artifacts (plus `SHA256SUMS.txt` and R8 `mapping.txt`), uploads workflow artifacts, and publishes a GitHub Release with the `.apk`, `.aab`, and checksums attached.
2. **Deploy AAB to Google Play (Production)** (`.github/workflows/deploy-play-store.yml`)
   - **Triggers**: Automatically via `workflow_run` whenever `Release Android (APK & AAB)` succeeds on a stable `v*` tag (excluding prerelease tags containing `-`), or manually via `workflow_dispatch` (deploying an existing GitHub Release tag's `.aab` or building a fresh signed `.aab`).
   - **Behavior**: Verifies the `.aab` is signed with a release upload certificate (rejecting debug-signed bundles), generates localized Play Store release notes from the GitHub Release body, and uploads the `.aab` (plus `mapping.txt` when present) to the Google Play **`production`** track via `r0adkll/upload-google-play@v1`.

### Required GitHub Repository Secrets

Configure these secrets under **Settings → Secrets and variables → Actions**:

| Secret | Used By | Description |
| --- | --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Release & Play Deploy | Base64-encoded Android upload keystore (`.jks` / `.keystore`): `base64 -w 0 upload-keystore.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | Release & Play Deploy | Keystore password |
| `ANDROID_KEY_ALIAS` | Release & Play Deploy | Upload key alias |
| `ANDROID_KEY_PASSWORD` | Release & Play Deploy | Upload key password |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Play Deploy | Full JSON contents of a Google Cloud Service Account key granted **Release Manager** permissions in Google Play Console |

Optional repository variable:
- `ANDROID_VERSION_CODE_OFFSET`: Non-negative integer added to `github.run_number` when computing default `versionCode` values.

> **First-Time Play Store Note**: Google Play Console requires the initial `.aab` for a brand-new application ID (`com.cachernews.app`) to be uploaded once manually in Play Console before automated API uploads to the `production` track succeed. While the Play Console listing is still in draft state, use `workflow_dispatch` with `release_status: draft`.
