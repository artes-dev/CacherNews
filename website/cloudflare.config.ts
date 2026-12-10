// CacherNews static website served from Cloudflare Workers Static Assets.
// Deploy with `cf deploy public` from this directory.
export default {
  worker: {
    name: "cachernews-site",
    compatibilityDate: "2026-12-01",
    assets: {
      // /privacy serves privacy.html; unknown paths return 404.html with HTTP 404.
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
    },
    // Cloudflare manages DNS records and TLS certificates for these custom domains.
    domains: ["cachernews.app", "www.cachernews.app"],
    workersDev: false,
  },
};
