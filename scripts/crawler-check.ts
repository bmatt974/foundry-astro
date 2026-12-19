#!/usr/bin/env node --experimental-strip-types
/**
 * Post-deployment check, run by hand: fetch one page of each type
 * under each crawler user agent and report, per answer, the status
 * code, the presence of the main content, and any difference in the
 * `<head>` against a plain browser.
 *
 * Usage:
 *   npm run check:crawlers -- <base-url>
 *   npm run check:crawlers -- http://localhost:4321 --host site-a.foundry-astro.test
 *   npm run check:crawlers -- <base-url> --paths /,/fr/colisee
 *   npm run check:crawlers -- <base-url> --agent "GPTBot=Mozilla/5.0 … GPTBot/1.2"
 *
 *   <base-url>  where the website answers: the local preview
 *               (`npm run dev`, `npm run preview:static`) or a deployed
 *               host. Redirects are reported, never followed.
 *   --host      website hostname, when it is not the one in the base
 *               URL (a preview reached through localhost). Sent as the
 *               Host header and used to ask the CMS for the pages.
 *   --locale    keep the pages of one locale (default: every locale
 *               the CMS serves on that hostname).
 *   --paths     pages to fetch instead of asking the CMS.
 *   --api       CMS API base; defaults to FOUNDRY_API_URL.
 *   --agent     one more user agent for this run, repeatable.
 *
 * Without `--paths` the pages come from the CMS, the same feed the
 * build reads: one landing, one author, one page of each page type,
 * among the locales served on the tested hostname (a sibling locale on
 * another hostname is left out), plus a path that must answer 404. Exits non-zero on any problem.
 */
import http from 'node:http';
import https from 'node:https';
import {
    CRAWLER_AGENTS,
    NOT_FOUND_PROBE,
    judgePage,
    pickSamplePages,
    type AgentAnswer,
    type CrawlerAgent,
    type SamplePage,
} from '../src/lib/crawler-check.ts';

const USAGE = 'Usage: npm run check:crawlers -- <base-url> [--host <hostname>] [--locale fr] [--paths /a,/b] [--api <url>] [--agent "Name=UA"]';
const TIMEOUT_MS = 30_000;

try {
    process.loadEnvFile('.env');
} catch {
    // No .env file: host env vars take over.
}

const args = process.argv.slice(2);
const positional: string[] = [];
const flags: { host?: string; paths?: string; api?: string; locale?: string } = {};
const agents: CrawlerAgent[] = [...CRAWLER_AGENTS];

for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
        console.log(USAGE);
        process.exit(0);
    }
    if (arg === '--host' || arg === '--paths' || arg === '--api' || arg === '--locale' || arg === '--agent') {
        const value = args[i + 1];
        if (value === undefined || value.startsWith('--')) {
            fail(`Flag ${arg} requires a value.`);
        }
        i++;
        if (arg === '--agent') {
            const separator = value.indexOf('=');
            if (separator < 1 || separator === value.length - 1) {
                fail('--agent expects "Name=User agent string".');
            }
            agents.push({ name: value.slice(0, separator), userAgent: value.slice(separator + 1) });
        } else {
            flags[arg.slice(2) as 'host' | 'paths' | 'api' | 'locale'] = value;
        }
    } else if (arg.startsWith('--')) {
        fail(`Unknown flag: ${arg}`);
    } else {
        positional.push(arg);
    }
}

if (positional.length !== 1) {
    fail(USAGE);
}

let baseUrl: URL;
try {
    baseUrl = new URL(positional[0]);
} catch {
    fail(`Not a URL: ${positional[0]}`);
}
const origin = baseUrl!.origin;
const hostname = flags.host ?? baseUrl!.hostname;

const pages = flags.paths
    ? [
        ...flags.paths.split(',').map((path) => path.trim()).filter((path) => path !== '')
            .map((path): SamplePage => ({ type: 'given', path: path.startsWith('/') ? path : `/${path}`, expectedStatus: 200 })),
        NOT_FOUND_PROBE,
    ]
    : await samplePagesFromCms(hostname);

console.log(`Checking ${origin} as ${hostname}: ${pages.length} page(s) x ${agents.length} agent(s).`);

let problemCount = 0;
for (const page of pages) {
    const answers: AgentAnswer[] = [];
    for (const agent of agents) {
        answers.push(await fetchAs(agent, page.path));
    }
    console.log(`\n${page.type}  ${page.path}  (expects ${page.expectedStatus})`);
    for (const verdict of judgePage(page, answers)) {
        const mark = verdict.problems.length === 0 ? 'ok  ' : 'FAIL';
        console.log(`  ${mark} ${verdict.agent.padEnd(22)} status ${String(verdict.status).padEnd(3)}  main ${String(verdict.mainTextLength).padStart(6)} chars  h1 ${verdict.hasH1 ? 'yes' : 'no '}`);
        for (const problem of verdict.problems) {
            console.log(`         ${problem}`);
        }
        problemCount += verdict.problems.length;
    }
}

console.log(`\n${problemCount === 0 ? 'No problem found.' : `${problemCount} problem(s) found.`}`);
process.exit(problemCount === 0 ? 0 : 1);

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────

function fail(message: string): never {
    console.error(message);
    process.exit(1);
}

/**
 * One GET as the given agent, redirects not followed. Goes through
 * `node:http(s)` rather than `fetch`, which silently drops a Host
 * header and would then read the wrong website on a shared preview.
 */
function fetchAs(agent: CrawlerAgent, path: string): Promise<AgentAnswer> {
    const target = new URL(`${origin}${path}`);
    const failed = (error: string): AgentAnswer => ({ agent: agent.name, status: 0, location: null, html: '', error });

    return new Promise((resolve) => {
        const request = (target.protocol === 'https:' ? https : http).request(target, {
            method: 'GET',
            headers: {
                'User-Agent': agent.userAgent,
                Accept: 'text/html,application/xhtml+xml',
                ...(flags.host ? { Host: flags.host } : {}),
            },
            // The certificate asked for is the website's, not the base URL's.
            ...(flags.host ? { servername: flags.host } : {}),
            timeout: TIMEOUT_MS,
        }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('error', (err) => resolve(failed(err.message)));
            response.on('end', () => resolve({
                agent: agent.name,
                status: response.statusCode ?? 0,
                location: response.headers.location ?? null,
                html: Buffer.concat(chunks).toString('utf-8'),
                error: null,
            }));
        });
        request.on('timeout', () => request.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} s`)));
        request.on('error', (err) => resolve(failed(err.message)));
        request.end();
    });
}

async function cmsJson(path: string): Promise<any> {
    const base = (flags.api ?? process.env.FOUNDRY_API_URL ?? 'http://foundry.test/api/v1').replace(/\/+$/, '');
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (process.env.FOUNDRY_PREVIEW_TOKEN) {
        headers['X-Preview-Token'] = process.env.FOUNDRY_PREVIEW_TOKEN;
    }
    let response: Response;
    try {
        response = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
        fail(`CMS unreachable at ${base} (${err instanceof Error ? err.message : String(err)}). Pass --api, or --paths to name the pages.`);
    }
    if (!response.ok) {
        fail(`CMS answered ${response.status} for ${path}. Check --host, or pass --paths to name the pages.`);
    }
    return await response.json();
}

async function samplePagesFromCms(host: string): Promise<SamplePage[]> {
    // The locales answered at this hostname: the feed below lists the
    // whole website, sibling hostnames included.
    const resolved = await cmsJson(`/resolve?host=${encodeURIComponent(host)}`);
    const locales: string[] = (resolved?.data?.locales ?? [])
        .filter((locale: any) => String(locale.hostname ?? '').toLowerCase() === host.toLowerCase())
        .map((locale: any) => String(locale.locale))
        .filter((locale: string) => flags.locale === undefined || locale === flags.locale);
    if (locales.length === 0) {
        fail(`The CMS serves no${flags.locale ? ` "${flags.locale}"` : ''} locale on ${host}. Check --host and --locale, or pass --paths.`);
    }

    const urls: any[] = [];
    for (let page = 1; ; page++) {
        const body = await cmsJson(`/websites/${encodeURIComponent(host)}/sitemap-urls?per_page=10000&page=${page}`);
        urls.push(...(body?.data?.urls ?? []));
        if (page >= (body?.data?.meta?.last_page ?? 1)) {
            break;
        }
    }

    const pageTypes = new Map<number, string | null>();
    for (const locale of locales) {
        const body = await cmsJson(`/websites/${encodeURIComponent(host)}/${encodeURIComponent(locale)}/pages?tree=1`);
        for (const node of body?.data ?? []) {
            pageTypes.set(node.id, node.page_type ?? null);
        }
    }

    return pickSamplePages(urls, pageTypes, locales);
}
