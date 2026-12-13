#!/usr/bin/env node --experimental-strip-types
/**
 * Build guard on the `<head>`: reads back every page the build wrote,
 * holds it against the route list the CMS gave the build, and exits
 * non-zero when a page breaks a rule of `src/lib/head-guard.ts` (Open
 * Graph tags, a single robots meta with `max-image-preview:large`,
 * feed link, favicon, no search-console verification tag or file) or
 * when the output does not cover the routes
 * (`src/lib/head-guard-build.ts`). A description or an image the API
 * payload did not carry is printed as a warning and does not refuse
 * the build (`REFUSE_WHEN_PAYLOAD_IS_EMPTY`).
 *
 * Last step of the post-build chain in `build-site.mjs`, so it judges
 * the final HTML. It can also be pointed at a build by hand:
 *
 *   npm run check:head -- dist/<hostname>/client
 *
 * The website is the directory's `<hostname>` (or WEBSITE_BUILD_HOSTNAME).
 * The CMS is asked for its hostnames and whether it is meant to have a
 * favicon; the records the build left next to `client/` give the route
 * list and what each payload carried. A CMS that cannot be asked, or a
 * missing route list, refuses the build: the guard never passes what
 * it could not read.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { websiteHasFavicon } from '../src/lib/anti-footprint/favicon.ts';
import { getAntiFootprint } from '../src/lib/anti-footprint/registry.ts';
import { readBuildRoutes } from '../src/lib/build-routes.ts';
import { checkBuildDirectory, formatBuildReport } from '../src/lib/head-guard-build.ts';
import { readHeadPayloads } from '../src/lib/head-payload.ts';

try {
    process.loadEnvFile('.env');
} catch {
    // No .env file: host env vars take over.
}

const explicit = process.argv[2];
const envHostname = process.env.WEBSITE_BUILD_HOSTNAME;

if (!explicit && !envHostname) {
    console.log('[check-head] No WEBSITE_BUILD_HOSTNAME and no directory given, skipping.');
    process.exit(0);
}

const root = explicit ?? path.join('dist', envHostname as string, 'client');
const buildRoot = path.dirname(path.resolve(root));
const hostname = envHostname ?? path.basename(buildRoot);

// A build carrying a preview token renders every page on request (see
// `devSsrForPrerenderedRoutes` in astro.config.mjs): there is no static
// page to read. Said loudly, because the consequence is easy to miss.
if (!explicit && (process.env.FOUNDRY_PREVIEW_TOKEN ?? '').trim() !== '') {
    const bar = '!'.repeat(72);
    console.warn([
        bar,
        '[check-head] HEAD GUARD NOT RUN: FOUNDRY_PREVIEW_TOKEN is set.',
        '[check-head] This build is a private preview that renders pages on request,',
        '[check-head] so NOTHING was checked: no Open Graph, robots, favicon, feed or',
        '[check-head] verification-tag rule. Never deploy it as a public website.',
        '[check-head] Build without the token to get a static build and the guard.',
        bar,
    ].join('\n'));
    process.exit(0);
}

if (!existsSync(root)) {
    console.error(`[check-head] ${root} does not exist: nothing was built to check.`);
    process.exit(1);
}

const website = await resolveWebsite(hostname);
if (website === null) {
    console.error(`[check-head] BUILD REFUSED for ${root}: the CMS could not be asked about ${hostname}, so its hostnames and favicon are unknown.`);
    process.exit(1);
}

const report = await checkBuildDirectory(root, {
    hasFavicon: website.hasFavicon,
    hostnames: website.hostnames,
    routes: readBuildRoutes(buildRoot),
    payloads: readHeadPayloads(buildRoot),
});

if (report.failures.length > 0) {
    console.error(`[check-head] BUILD REFUSED for ${root}`);
    console.error(formatBuildReport(report));
    process.exit(1);
}

console.log(`[check-head] ${root}\n${formatBuildReport(report)}`);

/**
 * What the guard needs to know about the website and cannot read in
 * the HTML: its own hostnames and whether it is meant to have a
 * favicon. Null when the CMS does not answer.
 */
async function resolveWebsite(host: string): Promise<{ hostnames: string[]; hasFavicon: boolean } | null> {
    const base = (process.env.FOUNDRY_API_URL ?? 'http://foundry.test/api/v1').replace(/\/+$/, '');
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (process.env.FOUNDRY_PREVIEW_TOKEN) {
        headers['X-Preview-Token'] = process.env.FOUNDRY_PREVIEW_TOKEN;
    }
    try {
        const response = await fetch(`${base}/resolve?host=${encodeURIComponent(host)}`, { headers });
        if (!response.ok) {
            console.error(`[check-head] /resolve returned ${response.status} for ${host}.`);
            return null;
        }
        const data = (await response.json())?.data;
        if (!data?.website?.slug) {
            return null;
        }
        const hostnames = (data.locales ?? [])
            .map((locale: { hostname?: string | null }) => locale.hostname)
            .filter((value: unknown): value is string => typeof value === 'string' && value !== '');

        return {
            hostnames: [...new Set<string>([host, ...hostnames])],
            hasFavicon: websiteHasFavicon(getAntiFootprint(data.website.template), data.website),
        };
    } catch (err) {
        console.error(`[check-head] /resolve unreachable (${err instanceof Error ? err.message : String(err)}).`);
        return null;
    }
}
