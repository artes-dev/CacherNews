# cachernews.app

Static marketing site, Privacy Policy, and Terms of Service for **CacherNews**, hosted on Cloudflare Workers Static Assets (`cachernews-site`) at `https://cachernews.app` and `https://www.cachernews.app`.

Zero build step, zero runtime dependencies, zero cookies, zero analytics, and zero third-party network requests (all fonts and images are self-hosted under `public/assets/`).

## Structure

| Path | Description |
| --- | --- |
| `public/index.html` | Landing page with interactive Status Dot, 4-theme live switcher, Screen Explorer, and 50/50 Foldable showcase |
| `public/privacy.html` | Privacy Policy served at `/privacy` (used by Google Play Console) |
| `public/terms.html` | Terms of Service served at `/terms` (used by Google Play Console) |
| `public/404.html` | Custom 404 page |
| `public/css/site.css` | Stylesheet matching CacherNews Light, Sepia, Dark, and OLED Black tokens |
| `public/js/site.js` | Vanilla JS for theme preview, Status Dot popover, Screen Explorer, and scroll reveals |
| `public/assets/fonts/` | Self-hosted Fira Sans WOFF2 weights (SIL OFL 1.1) |
| `public/assets/img/` | Original vector logo (`logo.svg`), favicons, 512px icon, `1200×630` Open Graph card (`og.jpg` / `og.png`), and WebP `v1.1.0` screenshots |
| `public/_headers` | Strict security headers (`CSP: default-src 'self'`, HSTS) and cache policies |
| `cloudflare.config.ts` | Cloudflare Workers Static Assets config (`cachernews-site`, custom domains) |

## Local Preview

```bash
python3 -m http.server 8765 --directory public
# Open http://127.0.0.1:8765/
```

## Deploy to Cloudflare

```bash
cd website
cf deploy public
```
