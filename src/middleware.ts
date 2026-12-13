/**
 * Multi-tenant middleware. Runs on every request, maps the HTTP
 * `Host` header to a website via the Foundry `/resolve` endpoint, and
 * stashes the resolution on `Astro.locals.tenant` for downstream pages.
 *
 * Resolution is cached in a module-scope `Map` keyed by hostname.
 * Both positive and negative results are cached (60s TTL) so a single
 * misconfigured hostname doesn't hammer the API. Module scope means
 * one cache per Node worker; in a multi-worker deploy that's N
 * independent caches, which is acceptable — the upstream `/resolve`
 * endpoint is cheap and rarely contended.
 *
 * Unknown hosts get an explicit 404 instead of falling through to
 * pages: rendering anything for a host the backend doesn't know about
 * leaks information ("this is the Astro server"). Better to look like
 * a parked domain.
 */

import { defineMiddleware } from 'astro:middleware';
import { matchAffiliateClickPath, redirectClick } from './lib/affiliate-redirect';
import { handleContactRequest, matchContactPath } from './lib/contact-form';
import { handleNewsletterRequest, matchNewsletterPath } from './lib/newsletter';
import { fetchWebsiteByHost, resolveTenantForBuild, type TenantResolution } from './lib/foundry';
import { normaliseHost, shouldUseBuildHostFallback } from './lib/host';
import { allowsThemeSwitch } from './lib/theme-switch';
import { useRoutes } from './lib/routes';

interface CacheEntry {
    /** null encodes a negative cache (host is known-unknown for the TTL window). */
    value: TenantResolution | null;
    expiresAt: number;
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, CacheEntry>();

const DEFAULT_TEMPLATE = 'basic';

async function resolveHost(host: string): Promise<TenantResolution | null> {
    const cached = cache.get(host);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.value;
    }

    const fresh = await fetchWebsiteByHost(host);
    cache.set(host, { value: fresh, expiresAt: Date.now() + CACHE_TTL_MS });
    return fresh;
}

export const onRequest = defineMiddleware(async (context, next) => {
    // Affiliate click dispatcher — short-circuits before any tenant
    // resolution so a click never pays for a CMS round-trip. Matches
    // `/{prefix}/{code}` where prefix is in the allow-list (see
    // lib/affiliate-prefixes.ts). Anything else falls through to the
    // normal page routing.
    const affiliateMatch = matchAffiliateClickPath(context.url.pathname);
    if (affiliateMatch) {
        // `clientAddress` feeds the GeoIP fallback on self-hosted
        // Node; some adapters throw when the socket address is
        // unavailable (prerender contexts, exotic runtimes), and a
        // click must never 500 over analytics enrichment.
        let clientAddress: string | null = null;
        try {
            clientAddress = context.clientAddress;
        } catch {
            // Adapter can't provide it — geo falls back to headers only.
        }

        // Cloudflare's `ctx.waitUntil` keeps the collector beacon
        // alive after the 302 returns — without it the runtime may
        // cancel the in-flight fetch. Absent everywhere else
        // (Node keeps the event loop alive on its own).
        const runtime = (context.locals as {
            runtime?: { ctx?: { waitUntil?: (promise: Promise<unknown>) => void } };
        }).runtime;
        const cfCtx = runtime?.ctx;
        const waitUntil = cfCtx?.waitUntil ? cfCtx.waitUntil.bind(cfCtx) : null;

        return redirectClick({
            code: affiliateMatch.code,
            request: context.request,
            url: context.url,
            clientAddress,
            waitUntil,
        });
    }

    // Contact form: the website's own server side receives the post
    // and forwards it to Foundry (lib/contact-form.ts). Dispatched
    // before tenant resolution for the same reason as a click: no CMS
    // round-trip, and Foundry decides which website the form belongs to.
    //
    // Newsletter: same route to Foundry, for the sign-up form and for
    // the links of its mails (lib/newsletter.ts).
    const isContact = matchContactPath(context.url.pathname);
    if (isContact || matchNewsletterPath(context.url.pathname)) {
        let clientAddress: string | null = null;
        try {
            clientAddress = context.clientAddress;
        } catch {
            // Adapter can't provide it: Foundry rate-limits on the headers' address or none.
        }
        const handle = isContact ? handleContactRequest : handleNewsletterRequest;

        return handle({ request: context.request, url: context.url, clientAddress });
    }

    // Resolve which tenant this request belongs to. Three layers:
    //
    //   1. `Astro.url.hostname` — populated even for prerendered
    //      routes in dev mode where it reflects the URL the
    //      browser navigated to. Always tried first.
    //   2. The real `Host` header — only consulted for non-
    //      prerendered routes (Astro logs a warning if `headers`
    //      is read on a prerender context, so we skip it there).
    //   3. `WEBSITE_BUILD_HOSTNAME` — env fallback for when no layer
    //      above names a tenant: at build time (Astro.url then carries
    //      a placeholder like `localhost`), and in `astro dev` when
    //      browsing `localhost:<port>` directly rather than through a
    //      proxy that sets a real Host header.
    //
    // Both loopback layers are filtered by `normaliseHost`, so a
    // `localhost` URL does not smuggle itself back in through the
    // `Host` header and burn a `/resolve` round-trip on a host the
    // backend can never know.
    let resolved: TenantResolution | null = null;
    let candidate = normaliseHost(context.url.hostname);
    if (!candidate && !context.isPrerendered) {
        candidate = normaliseHost(context.request.headers.get('host'));
    }

    if (candidate) {
        resolved = await resolveHost(candidate);
        if (resolved) {
            resolved.website.hostname = candidate;
        }
    }

    // `devSsrForPrerenderedRoutes` (astro.config.mjs) turns the
    // catch-all into an SSR route under `astro dev`, which makes
    // `isPrerendered` false for the very routes this fallback was
    // written to serve. Reinstating it under DEV keeps localhost dev
    // working — one dev server per port, no proxy and no wildcard DNS
    // needed. Production builds are untouched: the integration is
    // dev-only, and `import.meta.env.DEV` is false there.
    //
    // A host the backend rejected is NOT a missing host: it must fall
    // through to the 404 below, so a typo never renders the default
    // website while wearing another name.
    if (!resolved && shouldUseBuildHostFallback({
        candidate,
        isPrerendered: context.isPrerendered,
        isDev: import.meta.env.DEV,
    })) {
        resolved = await resolveTenantForBuild();
        if (!resolved && context.isPrerendered) {
            throw new Error(
                'WEBSITE_BUILD_HOSTNAME is required for prerendered builds.',
            );
        }
    }
    if (!resolved) {
        return new Response('Website not configured', { status: 404 });
    }

    let template = resolved.website.template ?? DEFAULT_TEMPLATE;

    // Dev-only theme override: `?theme=<name>` sets the active theme
    // for this request and persists via a session cookie so links on
    // the page keep the chosen theme. `?theme=` (empty) clears it and
    // reverts to the website's configured template. Unknown names
    // silently fall back to `basic` via the registry. Gated on DEV or a
    // preview build (slab's private preview): public builds ignore the
    // param entirely — `astro dev` runs even prerendered routes on
    // demand, so the override reaches every page locally.
    if (allowsThemeSwitch({ isDev: import.meta.env.DEV, previewToken: import.meta.env.FOUNDRY_PREVIEW_TOKEN })) {
        const queryOverride = context.url.searchParams.get('theme');
        if (queryOverride !== null) {
            if (queryOverride === '') {
                context.cookies.delete('foundry_dev_theme', { path: '/' });
            } else {
                context.cookies.set('foundry_dev_theme', queryOverride, {
                    path: '/',
                    httpOnly: false,
                    sameSite: 'lax',
                });
                template = queryOverride;
            }
        } else {
            const cookieOverride = context.cookies.get('foundry_dev_theme')?.value;
            if (cookieOverride) {
                template = cookieOverride;
            }
        }
    }

    context.locals.tenant = {
        website: resolved.website,
        locales: resolved.locales,
        defaultLocale: resolved.default_locale,
        template,
        themeConfig: resolved.website.theme_config ?? {},
        experiments: resolved.experiments,
        team: resolved.team,
        primaryAuthor: resolved.primary_author,
        injections: resolved.injections ?? [],
    };

    // Resolve the active locale against the tenant's locale rows,
    // matching on `path_prefix` rather than a generic 2-letter regex.
    // Supports all three Foundry routing modes uniformly:
    //
    //   1. Sub-directory with prefix on EVERY locale (`/en/…`, `/fr/…`)
    //      → longest-prefix match picks the locale from the URL.
    //   2. Sub-directory with default locale at root (`/colosseum`,
    //      `/fr/colisee`)   → only non-default locales have a prefix;
    //      paths without any matching prefix fall back to the default.
    //   3. Sub-domain or different TLD (`fr.example.com/colisee` or
    //      `example.fr/colisee`)   → no prefix on any locale; the
    //      hostname-driven tenant resolution already pinned the right
    //      website, and the locale falls back to that tenant's default.
    //
    // The previous regex-based heuristic broke modes 2-3: it treated
    // any 2-letter first segment as a locale, even when no locale row
    // actually had that prefix (e.g. `/ab` was mis-parsed as locale
    // `ab`, leaking through to the 404 fallback).
    //
    // The dev preview route prefixes URLs with `/preview/<locale>/…`,
    // so we honour that explicit hint when the first segment is
    // literally `preview`.
    const pathname = context.url.pathname;
    let activeLocale = resolved.default_locale ?? 'en';
    if (pathname.startsWith('/preview/')) {
        const previewSegments = pathname.split('/').filter(Boolean);
        const explicit = previewSegments[1];
        if (explicit !== undefined && resolved.locales.some((l) => l.locale === explicit)) {
            activeLocale = explicit;
        }
    } else {
        // Longest-prefix wins, so a deeper `/blog/fr` would beat a
        // bare `/fr` if both were configured. Today every Foundry
        // path_prefix is a single segment, but the algorithm is
        // future-proof.
        let bestLength = 0;
        for (const localeRow of resolved.locales) {
            if (!localeRow.path_prefix) {
                continue;
            }
            const prefix = localeRow.path_prefix.startsWith('/')
                ? localeRow.path_prefix
                : `/${localeRow.path_prefix}`;
            const matches = pathname === prefix || pathname.startsWith(`${prefix}/`);
            if (matches && prefix.length > bestLength) {
                activeLocale = localeRow.locale;
                bestLength = prefix.length;
            }
        }
    }
    context.locals.locale = activeLocale;

    // Surface the active locale's per-site `wording` overrides — null
    // when the locale has no overrides, or when no locale row matches
    // (the dictionary fallback then kicks in inside `useTranslations`).
    const activeLocaleRow = resolved.locales.find(
        (row) => row.locale === activeLocale,
    );
    context.locals.wording = activeLocaleRow?.wording ?? null;

    // Pre-build the named-route helper for the active locale. Every
    // theme component reads from here instead of hand-rolling
    // `/${locale}/...` strings — `route('home')`, `route('page', { slug })`,
    // `route('author', { slug })` all bake in path_prefix and wording.
    context.locals.route = useRoutes(activeLocaleRow);

    return next();
});
