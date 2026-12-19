/**
 * Post-deployment check: one page of each type is fetched under each
 * crawler user agent, and the answers are compared. A website can
 * serve its visitors and still turn a crawler away (a CDN bot rule, a
 * firewall preset, a rate limit), or serve it another page; neither
 * raises an error anywhere.
 *
 * Pure helpers only: `scripts/crawler-check.ts` does the fetching.
 */
import { createHash } from 'node:crypto';
import { parseHead } from './head-guard.ts';

export interface CrawlerAgent {
    name: string;
    userAgent: string;
}

/**
 * The first entry is the baseline the others are compared to: a plain
 * browser, what a visitor (or an engine checking for cloaking) gets.
 * The strings are the ones each engine documents; the project lists no
 * AI crawler yet, `--agent "Name=UA"` adds one for a run.
 */
export const CRAWLER_AGENTS: readonly CrawlerAgent[] = [
    {
        name: 'browser',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    },
    {
        name: 'googlebot-desktop',
        userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/141.0.0.0 Safari/537.36',
    },
    {
        name: 'googlebot-smartphone',
        userAgent: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    },
    {
        name: 'bingbot',
        userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
    },
];

export interface SamplePage {
    /** What the page stands for: `landing`, `author`, `page:guide`, `not-found`… */
    type: string;
    path: string;
    expectedStatus: number;
}

/** A path no website serves, to see the 404 page under each agent. */
export const NOT_FOUND_PROBE: SamplePage = {
    type: 'not-found',
    path: '/crawler-check-missing-page',
    expectedStatus: 404,
};

interface FeedUrl {
    path: string;
    kind: string;
    ref: string;
    locale?: string;
    indexable?: boolean;
}

/**
 * One page per type out of the sitemap-urls feed: the first landing,
 * the first author, and the first page of each `page_type` (read from
 * `pageTypes`, page id → type). Indexable pages are preferred, since
 * those are the ones a crawler is meant to read. Redirects are left
 * out; the 404 probe closes the list.
 *
 * The feed covers the whole website, every locale and every hostname.
 * `locales` keeps the pages of the locales served at the origin under
 * test: a sibling locale living on another hostname would be fetched
 * from the wrong place and read as a failure.
 */
export function pickSamplePages(
    urls: FeedUrl[],
    pageTypes: Map<number, string | null>,
    locales: readonly string[] | null = null,
): SamplePage[] {
    const picked = new Map<string, { url: FeedUrl; indexable: boolean }>();
    for (const url of urls) {
        if (url.kind === 'redirect') {
            continue;
        }
        if (locales !== null && !locales.includes(url.locale ?? '')) {
            continue;
        }
        let type = url.kind;
        if (url.kind === 'page') {
            const id = Number.parseInt(url.ref.replace(/^page:/, ''), 10);
            type = `page:${pageTypes.get(id) ?? 'untyped'}`;
        }
        const indexable = url.indexable !== false;
        const current = picked.get(type);
        if (current === undefined || (indexable && !current.indexable)) {
            picked.set(type, { url, indexable });
        }
    }

    const samples = [...picked.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([type, { url }]) => ({ type, path: url.path, expectedStatus: 200 }));

    return [...samples, NOT_FOUND_PROBE];
}

/**
 * The head as a set of comparable lines: the title, each meta and link
 * with its attributes, and a digest of each JSON-LD block.
 */
export function headSignature(html: string): string[] {
    const lines: string[] = [];
    const title = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
    if (title !== null) {
        lines.push(`title: ${title[1].trim()}`);
    }
    for (const tag of parseHead(html).tags) {
        const attrs = Object.entries(tag.attrs)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => `${key}="${value}"`)
            .join(' ');
        lines.push(`${tag.name} ${attrs}`);
    }
    const headEnd = html.search(/<\/head\s*>/i);
    const head = headEnd === -1 ? html : html.slice(0, headEnd);
    for (const match of head.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
        lines.push(`json-ld ${createHash('sha1').update(match[1].trim()).digest('hex').slice(0, 12)}`);
    }

    return lines;
}

export interface HeadDifference {
    /** Lines the baseline has and this answer lacks. */
    missing: string[];
    /** Lines this answer has and the baseline lacks. */
    added: string[];
}

export function diffHeads(baseline: string[], other: string[]): HeadDifference {
    const count = (lines: string[]): Map<string, number> => {
        const map = new Map<string, number>();
        for (const line of lines) {
            map.set(line, (map.get(line) ?? 0) + 1);
        }
        return map;
    };
    const base = count(baseline);
    const mine = count(other);
    const minus = (a: Map<string, number>, b: Map<string, number>): string[] =>
        [...a.entries()].flatMap(([line, n]) => Array(Math.max(0, n - (b.get(line) ?? 0))).fill(line));

    return { missing: minus(base, mine), added: minus(mine, base) };
}

export interface MainContent {
    /** Characters of visible text inside `<main>`, 0 when there is none. */
    textLength: number;
    /** Digest of that text: two answers carry the same content when it matches. */
    textHash: string;
    hasH1: boolean;
}

export function measureMainContent(html: string): MainContent {
    const clean = html
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    const open = /<main(?=[\s>])[^>]*>/i.exec(clean);
    const start = open === null ? -1 : open.index + open[0].length;
    const close = clean.lastIndexOf('</main');
    const inner = open === null ? '' : (close > start ? clean.slice(start, close) : clean.slice(start));
    const text = inner.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();

    return {
        textLength: text.length,
        textHash: createHash('sha1').update(text).digest('hex').slice(0, 12),
        hasH1: /<h1[\s>]/i.test(inner),
    };
}

export interface AgentAnswer {
    agent: string;
    status: number;
    /** `Location` of a redirect, null otherwise. */
    location: string | null;
    html: string;
    /** Set when the request itself failed (refused, timed out). */
    error: string | null;
}

export interface AgentVerdict {
    agent: string;
    status: number;
    mainTextLength: number;
    hasH1: boolean;
    problems: string[];
}

/**
 * Judge every answer for one page; the first answer is the baseline.
 * A problem is a wrong status, an absent main content, a main content
 * whose text is not the baseline's (compared by digest, so a rewrite
 * of the same length is seen), or a head that differs. A page that is
 * short for every agent is not a problem.
 */
export function judgePage(page: SamplePage, answers: AgentAnswer[]): AgentVerdict[] {
    const baseline = answers[0];
    const baselineHead = headSignature(baseline.html);
    const baselineMain = measureMainContent(baseline.html);

    return answers.map((answer, index) => {
        const main = measureMainContent(answer.html);
        const problems: string[] = [];

        if (answer.error !== null) {
            problems.push(`request failed: ${answer.error}`);
        } else if (answer.status !== page.expectedStatus) {
            problems.push(`status ${answer.status}, expected ${page.expectedStatus}`
                + (answer.location === null ? '' : ` (redirects to ${answer.location})`));
        }

        if (answer.error === null && answer.status === 200 && main.textLength === 0) {
            problems.push('main content absent: no text in <main>');
        }

        if (index > 0 && answer.error === null && baseline.error === null) {
            if (main.textHash !== baselineMain.textHash) {
                problems.push(`main content differs from ${baseline.agent}: ${main.textLength} characters against ${baselineMain.textLength}`);
            }
            const difference = diffHeads(baselineHead, headSignature(answer.html));
            for (const line of difference.missing) {
                problems.push(`head lacks, against ${baseline.agent}: ${line}`);
            }
            for (const line of difference.added) {
                problems.push(`head adds, against ${baseline.agent}: ${line}`);
            }
        }

        return { agent: answer.agent, status: answer.status, mainTextLength: main.textLength, hasH1: main.hasH1, problems };
    });
}
