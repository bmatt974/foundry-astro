/**
 * Head guard: what a built page must carry in its `<head>`, read in the
 * HTML the build wrote and never in what a template was asked to print.
 *
 * A generator forgets these tags silently and on every page at once
 * (the omission sits in the template), so the rule is a check that
 * refuses the build, not a line in a prompt:
 *
 *   - `og:title`, `og:description`, `og:image`, `og:url` on indexable
 *     pages, the last two as absolute http(s) URLs written in full,
 *     `og:url` once and on one of the website's own hostnames;
 *   - ONE robots meta, free of contradictions, carrying
 *     `max-image-preview:large` on indexable pages (the large previews
 *     of Discover depend on it);
 *   - the feed `<link>` on indexable pages when the website has a feed;
 *   - a favicon `<link>` on every page of a website meant to have one
 *     (`websiteHasFavicon()` in `lib/anti-footprint/favicon.ts`);
 *   - no search-console verification meta anywhere in the document:
 *     a property is verified by a DNS record, a tag in the page lets a
 *     copier claim the property and joins the websites that share it.
 *
 * Whether a page is indexable is what the CMS says about its route,
 * passed in by the caller. It is never read from the page: a stray
 * `noindex` on a route the CMS wants indexed is itself a refusal, and
 * switches no other check off.
 *
 * Pure functions only: `scripts/check-head.ts` walks a build with them
 * and `scripts/crawler-check.ts` compares heads between user agents.
 */

export type HeadRule =
    | 'coverage'
    | 'head'
    | 'og:title'
    | 'og:description'
    | 'og:image'
    | 'og:url'
    | 'payload'
    | 'robots'
    | 'feed'
    | 'favicon'
    | 'verification';

export interface HeadViolation {
    rule: HeadRule;
    message: string;
    /** `refuse` fails the build; `warn` is printed and lets it through. */
    severity: 'refuse' | 'warn';
}

/**
 * A page whose API payload carries no description or no image cannot
 * print `og:description` / `og:image`: the front never makes one up.
 * Until the back end supplies a per-website description and a default
 * social image, such a page is reported and the build goes on. Set to
 * `true` once it does, and the report becomes a refusal.
 *
 * Only these two tags, and only when the payload is known to be empty:
 * a value the payload had and the page lacks is always a refusal.
 */
export const REFUSE_WHEN_PAYLOAD_IS_EMPTY = false;

export interface HeadTag {
    name: string;
    attrs: Record<string, string>;
}

export interface ParsedHead {
    /** False when the document has no `<head>` element at all. */
    hasHead: boolean;
    /** `<meta>` and `<link>` tags of the head, in document order. */
    tags: HeadTag[];
    /** Every `<meta>` of the document, the body's strays included. */
    documentMetas: HeadTag[];
}

export interface HeadExpectations {
    /** The CMS wants this route indexed. */
    indexable: boolean;
    /** The page's own path and host, to tell a self-refresh from a redirect stub. */
    pagePath?: string;
    pageHost?: string;
    /** The website ships a feed, so indexable pages must link it. */
    hasFeed: boolean;
    /**
     * The website's own hostnames: `og:url` must sit on one of them.
     * Loopback names are refused even when listed.
     */
    hostnames: readonly string[];
    /**
     * The website is meant to have a favicon (`websiteHasFavicon()`).
     * When it is declared to have none, a page without the link passes.
     */
    hasFavicon: boolean;
    /**
     * What the API payload carried for this page, as the renderer saw
     * it. Absent when unknown, which is judged as if it carried both.
     */
    payload?: { description: boolean; image: boolean };
}

/** Meta names a search console asks to paste in the page. */
export const VERIFICATION_META_NAMES: readonly string[] = [
    'google-site-verification',
    'msvalidate.01',
    'yandex-verification',
];

const FEED_TYPES: readonly string[] = ['application/rss+xml', 'application/atom+xml'];

const ENTITIES: Record<string, string> = {
    amp: '&',
    quot: '"',
    apos: "'",
    lt: '<',
    gt: '>',
};

function decodeEntities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
        if (body[0] !== '#') {
            return ENTITIES[body.toLowerCase()] ?? whole;
        }
        const code = body[1].toLowerCase() === 'x'
            ? Number.parseInt(body.slice(2), 16)
            : Number.parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
}

/**
 * Read the attributes of a tag starting at `from` (just past the tag
 * name). Quoted values may hold a `>`, so the end of the tag is found
 * by walking the attributes rather than by searching for the first `>`.
 */
function readAttributes(html: string, from: number): { attrs: Record<string, string>; end: number } {
    const attrs: Record<string, string> = {};
    const pattern = /\s*(?:(\/?>)|([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?|\/)/y;
    let cursor = from;
    while (cursor < html.length) {
        pattern.lastIndex = cursor;
        const match = pattern.exec(html);
        if (match === null || match[0] === '') {
            break;
        }
        cursor = pattern.lastIndex;
        if (match[1] !== undefined) {
            break;
        }
        if (match[2] !== undefined) {
            const key = match[2].toLowerCase();
            if (!(key in attrs)) {
                attrs[key] = decodeEntities(match[3] ?? match[4] ?? match[5] ?? '');
            }
        }
    }
    return { attrs, end: cursor };
}

/** Blank what a tag scan must not read: comments, scripts, styles. */
function withoutRawText(html: string): string {
    return html
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/(<(script|style|template|noscript)\b[^>]*>)[\s\S]*?(<\/\2\s*>)/gi, '$1$3');
}

function scanTags(html: string, names: readonly string[]): HeadTag[] {
    const tags: HeadTag[] = [];
    const opener = new RegExp(`<(${names.join('|')})(?=[\\s/>])`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = opener.exec(html)) !== null) {
        const { attrs, end } = readAttributes(html, opener.lastIndex);
        tags.push({ name: match[1].toLowerCase(), attrs });
        opener.lastIndex = end;
    }
    return tags;
}

export function parseHead(html: string): ParsedHead {
    const clean = withoutRawText(html);
    const open = /<head(?=[\s>])[^>]*>/i.exec(clean);
    if (open === null) {
        return { hasHead: false, tags: [], documentMetas: scanTags(clean, ['meta']) };
    }
    // The head ends at `</head>` or at an explicit `<body>`, whichever
    // comes first: with `</head>` left out, a tag written in the body
    // is not a head tag, and no crawler reads it as one.
    const start = open.index + open[0].length;
    const close = clean.slice(start).search(/<\/head\s*>|<body(?=[\s>])/i);
    const head = close === -1 ? clean.slice(start) : clean.slice(start, start + close);

    return {
        hasHead: true,
        tags: scanTags(head, ['meta', 'link', 'base']),
        documentMetas: scanTags(clean, ['meta']),
    };
}

function metaContents(tags: HeadTag[], key: 'name' | 'property', value: string): string[] {
    return tags
        .filter((tag) => tag.name === 'meta' && (tag.attrs[key] ?? '').trim().toLowerCase() === value)
        .map((tag) => (tag.attrs.content ?? '').trim());
}

/** Content of every `<meta name="robots">` of the head. */
function robotsMetas(tags: HeadTag[]): string[] {
    return metaContents(tags, 'name', 'robots');
}

/** Directives of the robots and googlebot metas, lower-cased, `key:value` unspaced. */
function robotsDirectives(tags: HeadTag[]): string[] {
    return ['robots', 'googlebot']
        .flatMap((name) => metaContents(tags, 'name', name))
        .flatMap((content) => content.split(','))
        .map((directive) => directive.trim().toLowerCase().replace(/\s*:\s*/, ':'))
        .filter((directive) => directive !== '');
}

/** Directives that cannot hold together, as readable pairs; empty when coherent. */
function robotsContradictions(directives: string[]): string[] {
    const found: string[] = [];
    const has = (directive: string): boolean => directives.includes(directive);
    for (const [yes, no] of [['index', 'noindex'], ['follow', 'nofollow'], ['index', 'none'], ['follow', 'none'], ['all', 'noindex'], ['all', 'none']]) {
        if (has(yes) && has(no)) {
            found.push(`${yes} with ${no}`);
        }
    }
    for (const key of ['max-image-preview', 'max-snippet', 'max-video-preview']) {
        const values = new Set(directives.filter((directive) => directive.startsWith(`${key}:`)));
        if (values.size > 1) {
            found.push([...values].join(' with '));
        }
    }

    return found;
}

function relTokens(tag: HeadTag): string[] {
    return (tag.attrs.rel ?? '').toLowerCase().split(/\s+/).filter((token) => token !== '');
}

/**
 * The host of an absolute http(s) URL written in full, null otherwise.
 * `new URL()` alone repairs `https:cover` into `https://cover/`, so the
 * scheme, the two slashes and a host are required as written.
 */
export function absoluteHttpHost(value: string): string | null {
    if (!/^https?:\/\/[^\s/?#@]+/i.test(value)) {
        return null;
    }
    try {
        const url = new URL(value);
        return url.hostname === '' ? null : url.hostname.toLowerCase();
    } catch {
        return null;
    }
}

function isLoopbackHost(host: string): boolean {
    return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d+){3}$/.test(host) || host === '0.0.0.0';
}

/** A page that asks to stay out of the index. */
export function isNoindex(parsed: ParsedHead): boolean {
    return robotsDirectives(parsed.tags).some((directive) => directive === 'noindex' || directive === 'none');
}

/** Meta names that address crawlers, besides any name ending in `bot`. */
const CRAWLER_META_NAMES: readonly string[] = [
    'robots',
    'googlebot',
    'googlebot-news',
    'googlebot-image',
    'bingbot',
    'yandex',
    'slurp',
    'duckduckbot',
    'baiduspider',
    'applebot',
];

/**
 * A meta that IS a crawler directive: `robots`, a known crawler, or
 * any name ending in `bot`. Never `description`, `keywords` or a
 * social tag, whose text may well hold the word "none".
 */
function isCrawlerMeta(name: string): boolean {
    return CRAWLER_META_NAMES.includes(name) || name.endsWith('bot');
}

/**
 * Name of every crawler meta of the head that tells its crawler to
 * stay out (`noindex` or `none` as a directive): `robots`, `googlebot`,
 * but also `bingbot`, `googlebot-news`, `yandex`, `slurp`…
 */
export function noindexMetaNames(parsed: ParsedHead): string[] {
    return parsed.tags
        .filter((tag) => tag.name === 'meta')
        .map((tag) => ({ name: (tag.attrs.name ?? '').trim().toLowerCase(), content: tag.attrs.content ?? '' }))
        .filter(({ name, content }) => isCrawlerMeta(name)
            && content.split(',').some((directive) => ['noindex', 'none'].includes(directive.trim().toLowerCase())))
        .map(({ name }) => name);
}

function pathOf(value: string): string {
    const trimmed = value.replace(/[?#].*$/, '').replace(/\/+$/, '');
    return trimmed === '' ? '/' : trimmed;
}

/**
 * A stub that only forwards the visitor (the static redirects Astro
 * writes for renamed slugs): an IMMEDIATE refresh to ANOTHER URL. A
 * page that reloads itself, at once or every five minutes, is a normal
 * page. `pagePath` and `pageHost` give the page's own URL, to tell the
 * two apart: the same path on another host is a redirect.
 */
export function isRedirectStub(parsed: ParsedHead, pagePath?: string, pageHost = 'page.invalid'): boolean {
    return parsed.documentMetas.some((tag) => {
        if ((tag.attrs['http-equiv'] ?? '').trim().toLowerCase() !== 'refresh') {
            return false;
        }
        const match = /^\s*0(?:\.0*)?\s*[;,]\s*(?:url\s*=\s*)?['"]?([^'"\s]+)/i.exec(tag.attrs.content ?? '');
        if (match === null) {
            return false;
        }
        if (pagePath === undefined) {
            return true;
        }
        try {
            const own = pathOf(pagePath);
            const destination = new URL(match[1], `https://${pageHost}${own}/`);
            return destination.hostname.toLowerCase() !== pageHost.toLowerCase()
                || pathOf(decodeURI(destination.pathname)) !== own;
        } catch {
            return true;
        }
    });
}

/** Content of every `og:image` meta of the head. */
export function ogImages(parsed: ParsedHead): string[] {
    return metaContents(parsed.tags, 'property', 'og:image').filter((content) => content !== '');
}

/**
 * The `<base href>` of the head, the first one as browsers do, or null.
 * Every relative reference of the page resolves against it.
 */
export function baseHref(parsed: ParsedHead): string | null {
    const href = parsed.tags.find((tag) => tag.name === 'base' && (tag.attrs.href ?? '').trim() !== '')?.attrs.href;
    return href === undefined ? null : href.trim();
}

/** Href of every favicon link of the head. */
export function faviconHrefs(parsed: ParsedHead): string[] {
    return parsed.tags
        .filter((tag) => tag.name === 'link' && relTokens(tag).includes('icon'))
        .map((tag) => (tag.attrs.href ?? '').trim())
        .filter((href) => href !== '');
}

/** Href of every feed link of the head. */
export function feedHrefs(parsed: ParsedHead): string[] {
    return parsed.tags
        .filter((tag) => tag.name === 'link'
            && relTokens(tag).includes('alternate')
            && FEED_TYPES.includes((tag.attrs.type ?? '').trim().toLowerCase()))
        .map((tag) => (tag.attrs.href ?? '').trim())
        .filter((href) => href !== '');
}

/** The violations that fail the build, warnings left out. */
export function refusals(violations: HeadViolation[]): HeadViolation[] {
    return violations.filter((violation) => violation.severity === 'refuse');
}

/**
 * Every rule the page breaks, empty when it passes. Verification tags
 * are refused on any document; the rest is skipped on a redirect stub.
 * A route the CMS keeps out of the index is asked for its favicon, a
 * coherent robots meta and its noindex. A violation of severity `warn`
 * is reported without failing the build.
 */
export function checkHead(html: string, expectations: HeadExpectations): HeadViolation[] {
    const parsed = parseHead(html);
    const violations: HeadViolation[] = [];
    const refuse = (rule: HeadRule, message: string): void => {
        violations.push({ rule, message, severity: 'refuse' });
    };

    // Read in the raw document, comments included: a verification code
    // left in a commented-out tag is as readable as a live one.
    for (const tag of scanTags(html, ['meta'])) {
        const name = (tag.attrs.name ?? '').trim().toLowerCase();
        if (VERIFICATION_META_NAMES.includes(name)) {
            refuse('verification', `search-console verification meta "${name}" in the page: verify through a DNS record`);
        }
    }

    if (isRedirectStub(parsed, expectations.pagePath, expectations.pageHost)) {
        return violations;
    }

    if (!parsed.hasHead) {
        refuse('head', 'no <head> element');
        return violations;
    }

    if (expectations.hasFavicon && faviconHrefs(parsed).length === 0) {
        refuse('favicon', 'no <link rel="icon"> with an href');
    }

    const robots = robotsMetas(parsed.tags);
    const directives = robotsDirectives(parsed.tags);
    if (robots.length > 1) {
        refuse('robots', `${robots.length} robots metas in the head, a page carries one: ${robots.join(' | ')}`);
    }
    for (const contradiction of robotsContradictions(directives)) {
        refuse('robots', `contradicting robots directives: ${contradiction}`);
    }

    if (!expectations.indexable) {
        if (!isNoindex(parsed)) {
            refuse('robots', 'the CMS keeps this route out of the index but the page carries no noindex');
        }
        return violations;
    }

    for (const name of noindexMetaNames(parsed)) {
        refuse('robots', `the CMS wants this route indexed but the page carries a noindex in its "${name}" meta`);
    }

    // The two tags whose value only the API can give, and whether the
    // payload gave one (unknown counts as given).
    const payloadHas: Partial<Record<HeadRule, boolean>> = {
        'og:description': expectations.payload?.description ?? true,
        'og:image': expectations.payload?.image ?? true,
    };
    const missing = (property: HeadRule): HeadViolation => (
        payloadHas[property] === false
            ? {
                rule: property,
                message: `${property} missing: the API payload carries no value for it`,
                severity: REFUSE_WHEN_PAYLOAD_IS_EMPTY ? 'refuse' : 'warn',
            }
            : { rule: property, message: `${property} missing or empty`, severity: 'refuse' }
    );

    for (const property of ['og:title', 'og:description'] as const) {
        if (!metaContents(parsed.tags, 'property', property).some((content) => content !== '')) {
            violations.push(missing(property));
        }
    }
    for (const property of ['og:image', 'og:url'] as const) {
        const contents = metaContents(parsed.tags, 'property', property);
        const hosts = contents.map(absoluteHttpHost);
        if (!contents.some((content) => content !== '')) {
            violations.push(missing(property));
            continue;
        }
        if (hosts.includes(null)) {
            refuse(property, `${property} is not an absolute http(s) URL written in full: ${contents.join(', ')}`);
            continue;
        }
        if (property === 'og:url') {
            if (contents.length > 1) {
                refuse(property, `${contents.length} og:url metas, a page has one address: ${contents.join(', ')}`);
            }
            const own = expectations.hostnames.map((hostname) => hostname.toLowerCase());
            for (const host of new Set(hosts as string[])) {
                if (isLoopbackHost(host) || !own.includes(host)) {
                    refuse(property, `og:url is on ${host}, not on one of the website's hostnames (${own.join(', ') || 'none known'})`);
                }
            }
        }
    }

    if (!directives.includes('max-image-preview:large')) {
        refuse('robots', 'no robots meta carrying max-image-preview:large on an indexable page');
    }

    if (expectations.hasFeed && feedHrefs(parsed).length === 0) {
        refuse('feed', 'the website has a feed but the page does not link it');
    }

    return violations;
}

/** File names a search console asks to upload at the root of a website. */
export function isVerificationFile(fileName: string): boolean {
    return /^google[0-9a-f]{16}\.html$/i.test(fileName)
        || /^BingSiteAuth\.xml$/i.test(fileName)
        || /^yandex_[0-9a-f]+\.html$/i.test(fileName);
}
