// @ts-check
import { defineConfig, passthroughImageService } from 'astro/config';
import node from '@astrojs/node';
import tailwindcss from '@tailwindcss/vite';
import { resolveBuildTemplate } from './src/lib/build-template.ts';
import { allowsThemeSwitch } from './src/lib/theme-switch.ts';

// `astro.config.mjs` runs in raw Node before Vite, so `import.meta.env`
// isn't populated yet. Load `.env` into `process.env` so the config can
// read `FOUNDRY_API_URL` and friends. `loadEnvFile` is a no-op if the
// file is absent, which keeps CI / Docker builds (env via the host)
// working unchanged.
try {
    process.loadEnvFile('.env');
} catch {
    // No .env file — host env vars take over.
}

// ──────────────────────────────────────────────
// One build, whatever the deployment
// ──────────────────────────────────────────────
//
// The adapter is always Node: the build writes a static tree
// (`<outDir>/client/`: pages, sitemaps, robots.txt, assets) and a
// standalone Node server (`<outDir>/server/entry.mjs`).
//
//   - self-hosted and the private preview run the Node server;
//   - a bucket takes the static tree;
//   - an edge deployment (Cloudflare Workers with static assets) takes
//     the SAME static tree plus one small worker, `src/edge/worker.ts`,
//     for the paths a file cannot answer (affiliate redirect, contact
//     form, newsletter). wrangler bundles that worker straight from the
//     sources: no Astro adapter is involved, and nothing of this
//     config reaches it. Its configuration is written per hostname by
//     the last post-build step (`scripts/write-edge-config.ts`).
//
// There used to be a `DEPLOY_TARGET=cloudflare` branch here loading
// `@astrojs/cloudflare`. It was never installed and never built; the
// adapter line that fits this Astro no longer targets Cloudflare Pages
// and has no `routes` option. See
// `docs/strategy/decisions/2026-12-cloudflare-workers-static-assets.md`
// (in the CMS repo).

// Optional HMR overrides for when Astro is reached through a reverse
// proxy (Valet) on a different host/port. Leave unset to let Vite
// auto-detect — works when the browser hits :4321 directly with a
// `.test` hostname (Valet's dnsmasq resolves `*.test` to 127.0.0.1).
const HMR_HOST = process.env.HMR_HOST;
const HMR_CLIENT_PORT = process.env.HMR_CLIENT_PORT
    ? Number.parseInt(process.env.HMR_CLIENT_PORT, 10)
    : undefined;
// `HMR_VIA_HTTPS_PROXY=1` switches HMR to `wss://<page-host>:443` and
// lets Vite read the page's hostname at runtime — so every Valet
// subdomain (`demo.`, `site-a.`, `site-b.…`) keeps live-reload without
// per-subdomain env vars.
const HMR_VIA_HTTPS_PROXY = process.env.HMR_VIA_HTTPS_PROXY === '1';
// `HMR_DISABLE=1` turns HMR off entirely — useful for isolating bugs
// suspected to come from Vite's hot-update channel.
const HMR_DISABLE = process.env.HMR_DISABLE === '1';

// `ASTRO_PORT` gives each checkout its own dev port, so several git
// worktrees can serve at once. It belongs here rather than on the CLI:
// Astro loads .env into process.env before evaluating this config, so
// a per-worktree .env can set it — whereas `astro dev --port $VAR` in
// an npm script is expanded by the shell, which never read that file.
const DEV_PORT = process.env.ASTRO_PORT
    ? Number.parseInt(process.env.ASTRO_PORT, 10)
    : 4321;

// Multi-tenant builds drop each website's artefacts under
// `dist/<hostname>/` so successive `build:site` runs don't overwrite
// each other and several sites can be served in parallel locally.
// Falls back to plain `dist/` when WEBSITE_BUILD_HOSTNAME isn't set
// (e.g. running `astro build` directly without targeting a site).
const buildHostname = process.env.WEBSITE_BUILD_HOSTNAME;
const outDir = buildHostname ? `./dist/${buildHostname}` : './dist';

// ──────────────────────────────────────────────
// Static redirects — slug-history 301s emitted by the CMS
// ──────────────────────────────────────────────
//
// The CMS's `sitemap-urls` endpoint mixes `kind: 'redirect'` rows in
// with regular pages/authors/landings. Each one carries `target` and
// `status` (301/302) and represents an old slug that should redirect
// to the current canonical URL.
//
// They are fed into Astro's native `redirects` config. With the Node
// adapter they are answered by the Node server at request time. They
// are NOT part of the static tree: a bucket or an edge deployment of
// `client/` answers 404 on an old slug until a `_redirects` file (or
// the provider's equivalent) is written from this same list. Known
// gap, listed in the edge deployment decision.
/**
 * @param {string | undefined} hostname
 * @returns {Promise<Record<string, { status: 301 | 302 | 307 | 308; destination: string }>>}
 */
async function loadStaticRedirects(hostname) {
    if (!hostname) {
        return {};
    }
    const apiBase = (process.env.FOUNDRY_API_URL ?? 'http://foundry.test/api/v1').replace(/\/+$/, '');
    const previewToken = process.env.FOUNDRY_PREVIEW_TOKEN ?? null;
    /** @type {Record<string, string>} */
    const headers = { Accept: 'application/json' };
    if (previewToken) {
        headers['X-Preview-Token'] = previewToken;
    }

    /** @type {Record<string, { status: 301 | 302 | 307 | 308; destination: string }>} */
    const redirects = {};
    let page = 1;
    const perPage = 10000;
    while (true) {
        const url = `${apiBase}/websites/${encodeURIComponent(hostname)}/sitemap-urls?per_page=${perPage}&page=${page}`;
        let response;
        try {
            response = await fetch(url, { headers });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.warn(`[astro.config] sitemap-urls fetch failed (${message}); skipping static redirects.`);
            return {};
        }
        if (response.status === 404) {
            return {};
        }
        if (!response.ok) {
            console.warn(`[astro.config] sitemap-urls returned ${response.status}; skipping static redirects.`);
            return {};
        }
        const body = await response.json();
        const data = body?.data ?? {};
        const urls = data.urls ?? [];
        for (const entry of urls) {
            if (entry.kind !== 'redirect' || !entry.target) {
                continue;
            }
            // Last-wins on duplicate paths — harmless since the
            // observer guarantees each old slug points at the
            // current canonical URL.
            redirects[entry.path] = {
                status: entry.status ?? 301,
                destination: entry.target,
            };
        }
        const meta = data.meta ?? { last_page: 1 };
        if (page >= (meta.last_page ?? 1)) {
            break;
        }
        page += 1;
    }
    return redirects;
}

const staticRedirects = await loadStaticRedirects(buildHostname);
if (buildHostname && Object.keys(staticRedirects).length > 0) {
    console.log(`[astro.config] Loaded ${Object.keys(staticRedirects).length} static redirect(s) for ${buildHostname}.`);
}

// ──────────────────────────────────────────────
// Dev SSR override for prerendered routes
// ──────────────────────────────────────────────
//
// `[...path].astro` and `404.astro` ship with `prerender = true` so
// production builds emit one static HTML file per URL — zero compute
// at the edge, fast TTFB, SEO-friendly. The downside in `astro dev`:
// Astro applies the prerender semantics even on demand renders, so
// query strings are stripped from `Astro.url`, cookies set by
// middleware are no-ops, and the theme override (`?theme=` /
// foundry_dev_theme cookie) silently fails on those routes.
//
// This integration flips `prerender` to false in `astro dev`, and in
// a build carrying a preview token — slab's private preview of every
// website, which must answer each site, each draft and ?theme= live
// instead of the one site frozen at build time (2026-11-13). The
// middleware then reacts to ?theme= and cookies per request like any
// other SSR page. A public build has no token: its artefact keeps
// the prerender path, identical to before.
/**
 * The routes a public build writes as files and that `astro dev` and a
 * preview build answer on request instead: the pages, and what a
 * crawler asks first (robots.txt, the sitemaps and their stylesheet).
 * One server then answers every website by its Host header, which a
 * file frozen for one hostname cannot do.
 */
const ON_REQUEST_OUTSIDE_PUBLIC_BUILDS = [
    '[...path].astro',
    '404.astro',
    'robots.txt.ts',
    'sitemap.xml.ts',
    'sitemap-[group].xml.ts',
    '[...path].xsl.ts',
];

/**
 * @param {boolean} isPreviewBuild
 * @returns {import('astro').AstroIntegration}
 */
function devSsrForPrerenderedRoutes(isPreviewBuild) {
    let isDev = false;
    return {
        name: 'dev-ssr-for-prerendered-routes',
        hooks: {
            'astro:config:setup': ({ command }) => {
                isDev = command === 'dev';
            },
            'astro:route:setup': ({ route }) => {
                if (!isDev && !isPreviewBuild) {
                    return;
                }
                const path = route.component.replace(/\\/g, '/');
                if (ON_REQUEST_OUTSIDE_PUBLIC_BUILDS.some((page) => path.endsWith(`/pages/${page}`))) {
                    route.prerender = false;
                }
            },
        },
    };
}

/**
 * Pins the theme of a public build of one website, however the build
 * was started (`build:site`, or `astro build` with the hostname in the
 * environment). A preview build answers every website, so it keeps
 * every theme; so does a build that names no website.
 *
 * @param {boolean} isPreviewBuild
 * @returns {import('astro').AstroIntegration}
 */
function pinTheme(isPreviewBuild) {
    return {
        name: 'pin-theme',
        hooks: {
            'astro:config:setup': async ({ command, updateConfig, logger }) => {
                if (command !== 'build' || isPreviewBuild || !buildHostname) {
                    return;
                }
                const template = await resolveBuildTemplate(buildHostname, process.env.FOUNDRY_API_URL ?? 'http://foundry.test/api/v1');
                logger.info(`${buildHostname} is built with the theme ${template} only.`);
                updateConfig({ vite: { define: { __ACTIVE_TEMPLATE__: JSON.stringify(template) } } });
            },
        },
    };
}

const isPreviewBuild = allowsThemeSwitch({ isDev: false, previewToken: process.env.FOUNDRY_PREVIEW_TOKEN });

// https://astro.build/config
export default defineConfig({
    // SSR everywhere — every page hits the headless API per request,
    // there's no static content worth prerendering. Build output is
    // a standalone Node server (`<outDir>/server/entry.mjs`) launched
    // with `node <outDir>/server/entry.mjs` and reads HOST / PORT env
    // vars at boot.
    output: 'server',
    adapter: node({ mode: 'standalone' }),
    outDir,
    redirects: staticRedirects,
    integrations: [devSsrForPrerenderedRoutes(isPreviewBuild), pinTheme(isPreviewBuild)],

    // The dev toolbar injects a custom element + shadow DOM into
    // every page. Its global event listeners can interfere with
    // theme-specific JS (Bootstrap collapse, etc.) when the toolbar
    // is hosted inside an iframe (e.g. `/dev/preview`). Off by
    // default — flip on via `astro dev --devtoolbar` if needed.
    devToolbar: { enabled: false },

    // We don't use Astro's <Image> component — remote images go
    // through `lib/image.ts` which rewrites CDN URLs at template
    // time. The passthrough service spares us the sharp dependency
    // and the per-request CPU it would burn for nothing.
    image: {
        service: passthroughImageService(),
    },

    // Bind 0.0.0.0 so Astro accepts requests from any hostname
    // (multi-tenant setup needs this to receive proxied calls for
    // `site-a.foundry-astro.test`, `site-b.…`, …).
    //
    // `port` is what lets several checkouts serve at once: the port
    // identifies the worktree, the Host header still picks the website.
    server: {
        host: true,
        port: DEV_PORT,
    },
    vite: {
        plugins: [tailwindcss()],
        // A literal, so the theme registry's `if/else` branches collapse
        // in a build of one website and the other themes (their CSS and
        // scripts included) are tree-shaken out. Empty keeps every
        // theme; `pinTheme` above replaces it for a public build.
        define: {
            __ACTIVE_TEMPLATE__: JSON.stringify(''),
        },
        server: {
            // Multi-tenant dev needs to accept arbitrary Host headers
            // (each seeded `WebsiteLocale.hostname` is a potential value).
            // Vite blocks unknown hosts by default since v5.4; opening it
            // here is safe for local dev — production runs without
            // `astro dev`.
            allowedHosts: true,
            hmr: HMR_DISABLE
                ? false
                : HMR_HOST
                ? { host: HMR_HOST, clientPort: HMR_CLIENT_PORT, protocol: 'ws' }
                : HMR_VIA_HTTPS_PROXY
                ? { clientPort: 443, protocol: 'wss' }
                : undefined,
        },
    },
});
