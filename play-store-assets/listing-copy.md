# CacherNews — Google Play Store Listing Copy (v1.1.0)

Paste-ready metadata and store copy checked against Google Play Console limits:
- **App name:** `10 / 30` characters
- **Short description:** `77 / 80` characters
- **Full description:** verified `< 4,000` characters

---

## App Name (30 char max)

```text
CacherNews
```

## Short Description (80 char max)

```text
Offline-first Hacker News reader with Flight Sync, Reader mode & FTS5 search.
```

## Full Description (4,000 char max)

```text
Read Hacker News anywhere—even at 35,000 feet.

Most Hacker News apps break the moment your train goes underground or your plane door closes. CacherNews is engineered offline-first from day one: while online, it automatically caches the latest 100 threads, comments, and linked articles in the background—and tapping Go Offline before a flight batch-downloads up to 500 stories and articles straight to your device.

Browse live websites when connected, read clean offline articles with cached images when disconnected, search everything in milliseconds, and upvote or write replies offline while CacherNews syncs your queued actions automatically when you reconnect.

ONE-TAP FLIGHT SYNC & AUTOMATIC ROLLING CACHE
• Automatically caches your latest 50, 100, or 200 threads, comment trees, and linked articles in the background.
• Choose 100, 200, or 500 threads and tap Go Offline before boarding a flight.
• Smart extraction handles standard articles plus GitHub READMEs, ArXiv abstracts, PDFs, and YouTube metadata.
• Live progress with Pause, Resume, Cancel, and Retry Failed controls—plus configurable storage caps.
• Cold-starts instantly from local SQLite in Airplane Mode with zero blank screens or spinners.

GLANCEABLE CACHE & CONNECTION DOTS
• Top bar dot: Green when online (live WebView + auto-caching), Red when offline (Reader / Raw HTML + offline queue). Tap anytime for cache stats, disk size, or Manual Offline Mode.
• Story card dots: Green = comments & article cached, Amber = comments cached / article pending, Red = download failed (tap to inspect or retry), Gray = not cached yet.

LIVE WEBVIEW ONLINE, CLEAN READER OFFLINE
• View full live websites in WebView when connected, and switch effortlessly to distraction-free Reader mode (with locally cached images) or Raw HTML offline.
• Customize text size (XS–XXL / 80%–160%), font family (Sans, Serif, Mono), and line spacing right from the article toolbar.

VOTE & REPLY OFFLINE
• Sign in with your Hacker News account to upvote stories and write replies without internet access.
• Pending actions appear immediately inside the thread and wait safely in the Outbox Queue Manager, where you can edit, retry, or discard them anytime.
• Automatically posts in order when you reconnect—or restrict syncing to Wi-Fi only.

INSTANT OFFLINE SEARCH
• Full-text SQLite FTS5 search across cached story titles, comment bodies, and downloaded article text in milliseconds—even in Airplane Mode.
• Filter by All, Stories, Comments, or Articles, with optional online Algolia search when connected.

MADE FOR FOLDABLES & TABLETS
• Adaptive dual-pane master-detail layout on unfolded foldables and tablets, with a hinge-safe center gutter and a one-tap Full / Stories toggle to collapse the story list for full-width reading.
• Optional Side-by-Side Article + Comments mode on wide screens.
• Folding or unfolding preserves your open thread, scroll position, and in-progress reply draft.

5 THEMES & 4 ACCENT PALETTES
• Warm paper Light (default), book-ink Sepia, low-glare Dark, true #000000 OLED Black, and System.
• Accent colors: HN Vermilion, Terracotta, Editorial Indigo, and Forest Emerald.

PRIVATE BY DESIGN
• No CacherNews backend servers, no ads, and no tracking or analytics.
• Talks directly to official Hacker News APIs (Algolia & Firebase), news.ycombinator.com (only when signed in), and the article URLs you choose to cache.
• Session credentials are stored locally with Android Keystore-backed encryption and excluded from cloud backups.

CacherNews is an independent, unofficial client for Hacker News (news.ycombinator.com) and is not affiliated with Y Combinator.
```

---

## Play Console Metadata & Assets Checklist

| Field / Asset | Value / File | Specs |
| --- | --- | --- |
| **Package ID** | `com.cachernews.app` | — |
| **Publisher** | Artes Development LLC | — |
| **Website URL** | `https://cachernews.app` | Cloudflare Workers Static Assets |
| **Privacy Policy URL** | `https://cachernews.app/privacy` | Plain-English, zero-tracking policy |
| **Terms of Service URL** | `https://cachernews.app/terms` | Independent client & Play Store terms |
| **Category** | News & Magazines | Free, no ads, no IAP |
| **App icon** | `play-store-assets/app-icon-512.png` | `512×512` 24-bit opaque PNG |
| **Feature graphic** | `play-store-assets/feature-graphic.png` | `1024×500` 24-bit opaque PNG |
| **Phone screenshots (8)** | `play-store-assets/phone-screenshots/01..08*.png` | `1080×1920` (9:16), 24-bit opaque PNG |
| **Foldable screenshots (5)** | `play-store-assets/foldable-screenshots/01..05*.png` | `1:1` (`2076×2076`), `4:3` (`2400×1800`), `10:16` (`1200×1920`), 24-bit opaque PNG |
| **Tablet / Foldable screenshot** | `play-store-assets/tablet-foldable-screenshots/01-foldable-dual-pane-dark.png` | `2076×2152`, 24-bit opaque PNG |
| **Source repository** | `https://github.com/artes-dev/CacherNews` | Open source |
