/**
 * Affiliate runtime chain — helpers (lib/affiliate.ts) and the full
 * redirector (lib/affiliate-redirect.ts). Most logic lives in plain
 * functions so it can be unit-tested without booting Astro's request
 * pipeline; `redirectClick` is exercised end-to-end with a mocked
 * `fetch` covering both the link-map load and the collector beacon.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    __expireLinkMapCache,
    __resetLinkMapCache,
    generateClickUlid,
    getVisitorCountry,
    injectSubId,
    isAssistantUa,
    isCrawlerUa,
    loadLinkMap,
    affiliateHref,
    parseClickZone,
    parsePlacement,
    parseReferer,
    parseUaFamily,
    rawUserAgent,
    pickTarget,
    sendClickEvent,
    zonedHref,
    type LinkEntry,
} from '../src/lib/affiliate.ts';
import { matchAffiliateClickPath, parseBlockId, redirectClick } from '../src/lib/affiliate-redirect.ts';
import { AFFILIATE_PROXY_PREFIXES, affiliateRouteIncludes } from '../src/lib/affiliate-prefixes.ts';
import { __resetSearchMapCache } from '../src/lib/search-map.ts';

/** Laravel's Str::isUlid() shape — the collector validates against it. */
const ULID_REGEX = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Swaps `globalThis.fetch` for `handler` around `fn`, restoring the
 *  real fetch even when an assertion throws — the save/restore shape
 *  every fetch-mocking test used to hand-roll. */
async function withFakeFetch(
    handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
    fn: () => Promise<void>,
): Promise<void> {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
        handler(String(url), init)) as typeof fetch;
    try {
        await fn();
    } finally {
        globalThis.fetch = originalFetch;
    }
}

const BROWSER_UA = 'Mozilla/5.0 Chrome/124.0.0.0 Safari/537.36';

/** `redirectClick` takes the request plus its pre-parsed URL (the
 *  middleware hands over `context.url`) — build both from one href.
 *  A browser agent is set unless the test names one: a request with no
 *  agent is refused like a crawler. */
function clickArgs(href: string, init?: RequestInit): { request: Request; url: URL } {
    const headers = new Headers(init?.headers);
    if (!headers.has('user-agent')) {
        headers.set('user-agent', BROWSER_UA);
    }
    return { request: new Request(href, { ...init, headers }), url: new URL(href) };
}

// ──────────────────────────────────────────────
// affiliate-prefixes — shared source of truth
// ──────────────────────────────────────────────

test('affiliateRouteIncludes: derives one /prefix/* pattern per prefix', () => {
    assert.deepEqual(
        affiliateRouteIncludes(),
        AFFILIATE_PROXY_PREFIXES.map((p) => `/${p}/*`),
    );
    assert.ok(affiliateRouteIncludes().includes('/go/*'));
});

// ──────────────────────────────────────────────
// generateClickUlid — the click PK / partner subid
// ──────────────────────────────────────────────

test('generateClickUlid: 26 uppercase Crockford chars, Laravel-valid', () => {
    const ulid = generateClickUlid();
    assert.equal(ulid.length, 26);
    assert.match(ulid, ULID_REGEX);
});

test('generateClickUlid: unique across 1000 mints', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
        const ulid = generateClickUlid();
        assert.match(ulid, ULID_REGEX);
        seen.add(ulid);
    }
    assert.equal(seen.size, 1000, 'no collisions in 1000 mints');
});

test('generateClickUlid: timestamp prefix is monotonic-friendly', () => {
    // Two mints in the same millisecond share the 10-char time prefix;
    // what matters is the prefix decodes from Date.now(), so ordering
    // by ULID ≈ ordering by click time.
    const before = Date.now();
    const ulid = generateClickUlid();
    const after = Date.now();
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    let decoded = 0;
    for (const char of ulid.slice(0, 10)) {
        decoded = decoded * 32 + alphabet.indexOf(char);
    }
    assert.ok(decoded >= before && decoded <= after);
});

// ──────────────────────────────────────────────
// injectSubId — {subid} template substitution
// ──────────────────────────────────────────────

test('injectSubId: replaces the literal token', () => {
    assert.equal(
        injectSubId('https://p.test/?pid=1&subid={subid}', 'ULID1'),
        'https://p.test/?pid=1&subid=ULID1',
    );
});

test('injectSubId: replaces percent-encoded variants, any casing', () => {
    assert.equal(injectSubId('https://p.test/?u1=%7Bsubid%7D', 'X'), 'https://p.test/?u1=X');
    assert.equal(injectSubId('https://p.test/?u1=%7bsubid%7d', 'X'), 'https://p.test/?u1=X');
    assert.equal(injectSubId('https://p.test/?u1=%7BSubId%7d', 'X'), 'https://p.test/?u1=X');
    assert.equal(injectSubId('https://p.test/?u1={SUBID}', 'X'), 'https://p.test/?u1=X');
    // Mixed brace forms (one encoded, one literal) still count.
    assert.equal(injectSubId('https://p.test/?u1=%7Bsubid}', 'X'), 'https://p.test/?u1=X');
});

test('injectSubId: replaces every occurrence', () => {
    assert.equal(
        injectSubId('https://p.test/?a={subid}&b=%7Bsubid%7D', 'X'),
        'https://p.test/?a=X&b=X',
    );
});

test('injectSubId: no-op when the URL carries no token', () => {
    const url = 'https://p.test/?pid=1';
    assert.equal(injectSubId(url, 'X'), url);
});

test('injectSubId: never touches other placeholders', () => {
    const url = 'https://p.test/?d={deeplink}&s={subid}&k={site_key}&e=%7Bdeeplink%7D';
    assert.equal(
        injectSubId(url, 'X'),
        'https://p.test/?d={deeplink}&s=X&k={site_key}&e=%7Bdeeplink%7D',
    );
});

// ──────────────────────────────────────────────
// parsePlacement — ?p= allow-list
// ──────────────────────────────────────────────

test('parsePlacement: accepts exactly the eight enum slugs', () => {
    for (const slug of ['comparison_table', 'ticket_shelf', 'quick_pick', 'cta', 'inline_link', 'sidebar', 'deal', 'article', 'meta_search']) {
        assert.equal(parsePlacement(slug), slug);
    }
});

test('parsePlacement: rejects everything else', () => {
    assert.equal(parsePlacement(null), null);
    assert.equal(parsePlacement(''), null);
    assert.equal(parsePlacement('COMPARISON_TABLE'), null);
    assert.equal(parsePlacement('comparison_table '), null);
    assert.equal(parsePlacement('footer'), null);
    assert.equal(parsePlacement('<script>'), null);
});

// ──────────────────────────────────────────────
// parseReferer — host ("which sites send us traffic") + content-page
// path (page_id resolution), split from one header parse
// ──────────────────────────────────────────────

test('parseReferer: host and pathname extracted, query and fragment dropped', () => {
    assert.deepEqual(
        parseReferer('https://site-a.foundry-astro.test/fr/le-colisee?utm=x#top'),
        { host: 'site-a.foundry-astro.test', path: '/fr/le-colisee' },
    );
    assert.deepEqual(
        parseReferer('http://localhost:4321/'),
        { host: 'localhost:4321', path: '/' },
        'non-default port kept on the host',
    );
});

test('parseReferer: null on missing / malformed', () => {
    assert.equal(parseReferer(null), null);
    assert.equal(parseReferer(''), null);
    assert.equal(parseReferer('not a url'), null);
});

// ──────────────────────────────────────────────
// getVisitorCountry
// ──────────────────────────────────────────────

test('getVisitorCountry: reads each platform CDN header, normalised to uppercase', () => {
    const cases: Array<[header: string, raw: string, expected: string]> = [
        ['cf-ipcountry', 'FR', 'FR'], // Cloudflare Pages / Workers
        ['x-vercel-ip-country', 'us', 'US'], // Vercel Edge
        ['x-nf-country', 'DE', 'DE'], // Netlify Edge
        ['cloudfront-viewer-country', 'GB', 'GB'], // AWS CloudFront
    ];
    for (const [header, raw, expected] of cases) {
        assert.equal(getVisitorCountry(new Headers({ [header]: raw })), expected, header);
    }
});

test('getVisitorCountry: returns null when no header present', () => {
    const h = new Headers();
    assert.equal(getVisitorCountry(h), null);
});

test('getVisitorCountry: ignores malformed values', () => {
    const h = new Headers({ 'cf-ipcountry': 'XX-WEIRD-VALUE' });
    assert.equal(getVisitorCountry(h), null);
});

// ──────────────────────────────────────────────
// pickTarget
// ──────────────────────────────────────────────

function makeEntry(): LinkEntry {
    return {
        default: { account_id: 1, url: 'https://viator.com/?pid=fr' },
        geo_rules: [
            { match: ['US', 'CA'], account_id: 2, url: 'https://viator.com/?pid=us' },
            { match: ['GB', 'AU'], account_id: 3, url: 'https://gyg.com/?cmp=en' },
        ],
    };
}

test('pickTarget: returns first matching geo_rule', () => {
    const r = pickTarget(makeEntry(), 'US');
    assert.equal(r.url, 'https://viator.com/?pid=us');
    assert.equal(r.account_id, 2);
    assert.equal(r.geo_rule_idx, 0);
});

test('pickTarget: second rule wins for its match list', () => {
    const r = pickTarget(makeEntry(), 'AU');
    assert.equal(r.url, 'https://gyg.com/?cmp=en');
    assert.equal(r.geo_rule_idx, 1);
});

test('pickTarget: falls back to default when no rule matches', () => {
    const r = pickTarget(makeEntry(), 'JP');
    assert.equal(r.url, 'https://viator.com/?pid=fr');
    assert.equal(r.geo_rule_idx, -1);
});

test('pickTarget: falls back to default when country is null', () => {
    const r = pickTarget(makeEntry(), null);
    assert.equal(r.url, 'https://viator.com/?pid=fr');
    assert.equal(r.geo_rule_idx, -1);
});

test('pickTarget: returns default when entry has no geo_rules', () => {
    const entry: LinkEntry = { default: { account_id: 5, url: 'https://x.com' } };
    const r = pickTarget(entry, 'US');
    assert.equal(r.url, 'https://x.com');
    assert.equal(r.geo_rule_idx, -1);
});

// ──────────────────────────────────────────────
// loadLinkMap — stale-while-error cache
// ──────────────────────────────────────────────

function v2Payload() {
    return {
        version: 2,
        generated_at: '2026-09-05T00:00:00Z',
        site: { slug: 'test', id: 1 },
        links: {
            abc123def456: { default: { account_id: 1, url: 'https://x.com' } },
        },
    };
}

test('loadLinkMap: parses a healthy response and caches it', async () => {
    __resetLinkMapCache();
    let fetchCount = 0;
    await withFakeFetch(() => {
        fetchCount++;
        return new Response(JSON.stringify(v2Payload()), { status: 200 });
    }, async () => {
        const m1 = await loadLinkMap('http://example.test');
        assert.ok(m1);
        assert.equal(m1.links.abc123def456.default.url, 'https://x.com');

        // Second call should hit the cache, not the fetch.
        const m2 = await loadLinkMap('http://example.test');
        assert.equal(m2, m1, 'same reference on cache hit');
        assert.equal(fetchCount, 1);
    });
});

test('loadLinkMap: cold start returns null on 404 / network failure', async () => {
    __resetLinkMapCache();
    await withFakeFetch(() => new Response('not found', { status: 404 }), async () => {
        assert.equal(await loadLinkMap('http://example.test'), null);
    });

    __resetLinkMapCache();
    await withFakeFetch(() => {
        throw new Error('network down');
    }, async () => {
        assert.equal(await loadLinkMap('http://example.test'), null);
    });
});

test('loadLinkMap: keeps serving the last valid map when a refresh fails', async () => {
    __resetLinkMapCache();
    let mode: 'ok' | 'down' | 'garbage' = 'ok';
    let fetchCount = 0;
    await withFakeFetch(() => {
        fetchCount++;
        if (mode === 'down') {
            throw new Error('origin down');
        }
        if (mode === 'garbage') {
            return new Response('<html>edge error page</html>', { status: 200 });
        }
        return new Response(JSON.stringify(v2Payload()), { status: 200 });
    }, async () => {
        const fresh = await loadLinkMap('http://example.test');
        assert.ok(fresh);

        // TTL expires, origin goes down → the stale map keeps serving.
        __expireLinkMapCache();
        mode = 'down';
        const stale = await loadLinkMap('http://example.test');
        assert.equal(stale, fresh, 'stale map served on refresh failure');
        assert.equal(fetchCount, 2);

        // Error cooldown: the very next call does NOT re-fetch.
        const throttled = await loadLinkMap('http://example.test');
        assert.equal(throttled, fresh);
        assert.equal(fetchCount, 2, 'no refetch during the 15s cooldown');

        // A 200 that isn't a plausible map must not clobber the good one.
        __expireLinkMapCache();
        mode = 'garbage';
        const afterGarbage = await loadLinkMap('http://example.test');
        assert.equal(afterGarbage, fresh, 'garbage response never replaces a valid map');
    });
});

test('loadLinkMap: cold-start failures are also throttled', async () => {
    __resetLinkMapCache();
    let fetchCount = 0;
    await withFakeFetch(() => {
        fetchCount++;
        throw new Error('down');
    }, async () => {
        assert.equal(await loadLinkMap('http://example.test'), null);
        assert.equal(await loadLinkMap('http://example.test'), null);
        assert.equal(fetchCount, 1, 'second cold-start miss is served from the cooldown');
    });
});

test('loadLinkMap: tolerates v1 maps (no version) and unknown fields', async () => {
    __resetLinkMapCache();
    const payload = {
        // v1: no `version`, targets carry platform_id instead of
        // account_id — plus fields no consumer has ever heard of.
        generated_at: '2026-01-01T00:00:00Z',
        site: { slug: 'test', id: 7, future_field: true },
        experimental_top_level: { nested: [1, 2, 3] },
        links: {
            oldcode: {
                default: { platform_id: 9, url: 'https://legacy.test/x', shiny_new_flag: 'yes' },
                geo_rules: [{ match: ['US'], platform_id: 9, url: 'https://legacy.test/us', extra: 1 }],
                unknown_entry_field: 'ignored',
            },
        },
    };

    await withFakeFetch(() => new Response(JSON.stringify(payload), { status: 200 }), async () => {
        const map = await loadLinkMap('http://example.test');
        assert.ok(map, 'v1 map loads');
        const target = pickTarget(map.links.oldcode, 'US');
        assert.equal(target.url, 'https://legacy.test/us');
        assert.equal(target.account_id ?? null, null, 'v1 platform_id is not mistaken for an account');
    });
    __resetLinkMapCache();
});

test('loadLinkMap: tolerates a legacy empty `links: []` as an empty object', async () => {
    // PHP's json_encode used to spell an empty links set `[]`. Zero
    // links is a VALID map — every code answers 404, not 503.
    __resetLinkMapCache();
    const payload = { generated_at: '2026-09-05T00:00:00Z', site: { slug: 'test', id: 1 }, links: [] };

    await withFakeFetch(() => new Response(JSON.stringify(payload), { status: 200 }), async () => {
        const map = await loadLinkMap('http://example.test');
        assert.ok(map, 'an empty map is a valid map, not a load failure');
        assert.ok(!Array.isArray(map.links), 'legacy [] is normalized to an object');
        assert.deepEqual(Object.keys(map.links), []);
    });
    __resetLinkMapCache();
});

test('loadLinkMap: rejects malformed payloads on cold start', async () => {
    const malformedLinks = [
        [{ default: { url: 'https://x.test' } }], // non-empty array
        { abc: {} }, // entry without default
        { abc: { default: {} } }, // default without url
        { abc: { default: { url: '' } } }, // empty url
        { abc: { default: { url: 42 } } }, // non-string url
        { abc: { default: { url: 'https://x.test' }, geo_rules: 'US' } }, // geo_rules not an array
        { abc: { default: { url: 'https://x.test' }, geo_rules: [{ url: 'https://x.test' }] } }, // rule without match
        { abc: { default: { url: 'https://x.test' }, geo_rules: [{ match: ['US'] }] } }, // rule without url
    ];

    for (const links of malformedLinks) {
        __resetLinkMapCache();
        const payload = { site: { slug: 'test', id: 1 }, links };
        await withFakeFetch(() => new Response(JSON.stringify(payload), { status: 200 }), async () => {
            assert.equal(
                await loadLinkMap('http://example.test'),
                null,
                `rejected: ${JSON.stringify(links)}`,
            );
        });
    }
    __resetLinkMapCache();
});

// ──────────────────────────────────────────────
// parseUaFamily — best-effort browser bucketing for the dashboard
// ──────────────────────────────────────────────

/** Declared crawlers, fetchers and HTTP libraries. Several ship
 *  browser tokens (`Chrome/`, `Safari/`), which is why the crawler test
 *  has to run before the browser buckets. */
const CRAWLER_AGENTS: Record<string, string> = {
    googlebotDesktop: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/131.0.0.0 Safari/537.36',
    googlebotMobile: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    bingbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
    googlebotLegacy: 'Googlebot/2.1 (+http://www.google.com/bot.html)',
    adsbot: 'AdsBot-Google (+http://www.google.com/adsbot.html)',
    ahrefs: 'AhrefsBot/7.0',
    baidu: 'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
    yahoo: 'Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)',
    yeti: 'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)',
    headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/124.0.0.0 Safari/537.36',
    // Indexing and training agents of the assistant vendors.
    gptbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    oaiSearchBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)',
    claudeBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    claudeWeb: 'Mozilla/5.0 (compatible; Claude-Web/1.0; +http://www.anthropic.com)',
    anthropicAi: 'Mozilla/5.0 (compatible; anthropic-ai/1.0; +http://www.anthropic.com)',
    perplexityBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    metaExternalAgent: 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    metaWebIndexer: 'meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    metaExternalAds: 'meta-externalads/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    metaWebIndexerBare: 'meta-webindexer/1.1',
    metaExternalAdsBare: 'meta-externalads/1.1',
    mistralIndex: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-Index/1.0; +https://docs.mistral.ai/robots)',
    mistralTraining: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-Training/1.0; +https://docs.mistral.ai/robots)',
    duckAssist: 'Mozilla/5.0 (compatible; DuckAssistBot/1.2; +http://duckduckgo.com/duckassistbot.html)',
    curlThenAssistant: 'curl/8.7.1 ChatGPT-User',
    cohere: 'cohere-ai',
    // The literal forms the vendors document (Meta's reference is a RELATIVE path).
    gptbotDocumented: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot',
    oaiSearchBotDocumented: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot',
    oaiSearchBotRobotsFetch: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; robots.txt; +https://openai.com/searchbot',
    oaiAdsBotDocumented: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-AdsBot/1.0; +https://openai.com/adsbot',
    perplexityBotDocumented: 'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    metaExternalAgentDocumented: 'meta-externalagent/1.1 (+/documentation/sharing/webmasters/web-crawlers)',
    metaWebIndexerDocumented: 'meta-webindexer/1.1 (+/documentation/sharing/webmasters/web-crawlers)',
    metaExternalAdsDocumented: 'meta-externalads/1.1 (+/documentation/sharing/webmasters/web-crawlers)',
    // A crawler token outside the reference still wins over the assistant token.
    fetcherWithCrawlerToken: 'meta-externalfetcher/1.1 Scrapy-crawler (+/documentation/sharing/webmasters/web-crawlers)',
    // An assistant token next to a crawler token, inside a URL or
    // inside another word: still a crawler.
    gptbotAssistantInUrl: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/ChatGPT-User)',
    gptbotAssistantSecondToken: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; ChatGPT-User/1.0; +https://openai.com/gptbot)',
    assistantInsideAnotherWord: 'NotChatGPT-UserBot/1.0',
    curlAssistantInUrl: 'curl/8.7.1 (+https://example.test/Claude-User)',
    // Another Google fetcher quoting the Google-Agent page stays a crawler.
    googleOtherAgentInUrl: 'Mozilla/5.0 (compatible; GoogleOther; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)',
    googleExtendedThenAgent: 'Mozilla/5.0 (compatible; Google-Extended; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)',
    googleAgentWithCrawlerToken: 'Mozilla/5.0 (compatible; Google-Agent; Googlebot/2.1; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)',
    // Link-preview fetchers.
    facebook: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    whatsappPreview: 'WhatsApp/2.23.20.0 A',
    viberPreview: 'Viber/21.5.0.3',
    skypePreview: 'Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5',
    slackImgProxy: 'Slack-ImgProxy (+https://api.slack.com/robots)',
    embedly: 'Mozilla/5.0 (compatible; Embedly/0.2; +http://support.embed.ly/)',
    iframely: 'Iframely/1.3.1 (+https://iframely.com/docs/about)',
    // Google agents with no crawler word.
    googleSafety: 'Google-Safety',
    googleWebPreview: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Google Web Preview',
    googlePageRenderer: 'Mozilla/5.0 (Linux; Android 8.0; Pixel 2 Build/OPD3.170816.012; Google-PageRenderer) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    googleSiteVerification: 'Mozilla/5.0 (compatible; Google-Site-Verification/1.0)',
    googleFavicon: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/49.0.2623.75 Safari/537.36 Google Favicon',
    googleProducer: 'GoogleProducer; (+https://developers.google.com/search/docs/crawling-indexing/google-producer)',
    // Bare HTTP libraries.
    curl: 'curl/8.7.1',
    pythonRequests: 'python-requests/2.32.3',
    goHttp: 'Go-http-client/2.0',
    apacheHttpClient: 'Apache-HttpClient/4.5.14 (Java/17.0.9)',
    ruby: 'Ruby',
    faraday: 'Faraday v2.9.0',
    php: 'PHP/8.3.4',
    dalvik: 'Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230901.001)',
    postman: 'PostmanRuntime/7.37.3',
};

/** Assistants fetching for a person: served like a visitor, counted
 *  apart. Note the crawler words in their documentation URLs. */
const ASSISTANT_AGENTS: Record<string, string> = {
    chatgptUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    claudeUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
    perplexityUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
    metaExternalFetcher: 'meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    metaExternalFetcherBare: 'meta-externalfetcher/1.1',
    // The literal forms the vendors document.
    metaExternalFetcherDocumented: 'meta-externalfetcher/1.1 (+/documentation/sharing/webmasters/web-crawlers)',
    perplexityUserDocumented: 'Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
    mistralUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-User/1.0; +https://docs.mistral.ai/robots)',
    // Google's documented desktop and mobile forms: a full Chrome agent
    // whose reference URL holds the word "crawling".
    googleAgentDesktop: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)',
    googleAgentMobile: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)',
};

/** Visitors, in-app webviews included: the revenue side. */
const BROWSER_AGENTS: Record<string, [ua: string, family: string]> = {
    chrome: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', 'Chrome'],
    safari: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1', 'Safari'],
    firefox: ['Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0', 'Firefox'],
    // Edge ships a Chrome token — Edge must win the match order.
    edge: ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0', 'Edge'],
    edgeAndroid: ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 EdgA/124.0.2478.62', 'Edge'],
    edgeIos: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/124.0.2478.50 Mobile/15E148 Safari/605.1.15', 'Edge'],
    chromeIos: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1', 'Chrome'],
    opera: ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 OPR/110.0.0.0', 'Opera'],
    // A phone brand ending in "bot": a visitor, not a crawler.
    cubotPhone: ['Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 21) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36', 'Chrome'],
    // In-app webviews.
    facebookIos: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0.0.38.108]', 'Other'],
    facebookAndroid: ['Mozilla/5.0 (Linux; Android 13; SM-S918B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/461.0.0.37.85;]', 'Chrome'],
    instagramIos: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 325.0.0.34.90 (iPhone15,2; iOS 17_4; en_US; en; scale=3.00; 1179x2556; 583949379)', 'Other'],
    instagramAndroid: ['Mozilla/5.0 (Linux; Android 13; SM-S918B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 Instagram 314.0.0.20.114 Android (33/13; 450dpi; 1080x2115; samsung; SM-S918B; dm3q; qcom; en_US; 554218484)', 'Chrome'],
    tiktokIos: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_33.8.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US isDarkMode/0 WKWebView/1 BytedanceWebview/d8a21c6', 'Other'],
    tiktokAndroid: ['Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.144 Mobile Safari/537.36 trill_2023109050 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/31.9.5 ByteLocale/en ByteFullLocale/en Region/US BytedanceWebview/d8a21c6', 'Chrome'],
    googleAppIos: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/309.0.612106907 Mobile/15E148 Safari/604.1', 'Safari'],
    googleAppAndroid: ['Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 GSA/15.16.37.28.arm64', 'Chrome'],
    // The app token ENDS the agent: a visitor, unlike the `WhatsApp/…` preview fetcher.
    whatsappInApp: ['Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.1.6', 'Chrome'],
    viberInApp: ['Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 Viber/21.5.0.3', 'Chrome'],
    snapchatInApp: ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Snapchat/12.80.0.33 (like Safari/8617.2.4.10.8, panda)', 'Safari'],
};

test('parseUaFamily: every declared crawler is a Bot, browser tokens or not', () => {
    for (const [name, ua] of Object.entries(CRAWLER_AGENTS)) {
        assert.equal(isCrawlerUa(ua), true, name);
        assert.equal(isAssistantUa(ua), false, name);
        assert.equal(parseUaFamily(ua), 'Bot', name);
    }
});

test('parseUaFamily: an assistant acting for a person is an Assistant, not a crawler', () => {
    for (const [name, ua] of Object.entries(ASSISTANT_AGENTS)) {
        assert.equal(isAssistantUa(ua), true, name);
        assert.equal(isCrawlerUa(ua), false, name);
        assert.equal(parseUaFamily(ua), 'Assistant', name);
    }
});

test('parseUaFamily: buckets real-traffic UA strings into families', () => {
    for (const [name, [ua, family]] of Object.entries(BROWSER_AGENTS)) {
        assert.equal(isCrawlerUa(ua), false, name);
        assert.equal(isAssistantUa(ua), false, name);
        assert.equal(parseUaFamily(ua), family, name);
    }
});

test('parseUaFamily: an assistant token inside another word or a URL makes no assistant', () => {
    // No crawler token either: plain unknown agents, served as visitors.
    for (const ua of ['MyChatGPT-User/1.0', 'ChatGPT-Users/1.0', 'Agent/1.0 (+https://example.test/Perplexity-User)']) {
        assert.equal(isAssistantUa(ua), false, ua);
        assert.equal(parseUaFamily(ua), 'Other', ua);
    }
});

test('parseUaFamily: a missing agent is neither a family nor a crawler', () => {
    assert.equal(parseUaFamily(null), null);
    assert.equal(parseUaFamily(''), null);
    assert.equal(isCrawlerUa(null), false);
    assert.equal(isCrawlerUa(''), false);
    assert.equal(isAssistantUa(null), false);
    assert.equal(parseUaFamily('SomeUnknownAgent/1.0'), 'Other');
});

// ──────────────────────────────────────────────
// matchAffiliateClickPath — middleware dispatcher matcher
// ──────────────────────────────────────────────

test('matchAffiliateClickPath: returns prefix+code for valid affiliate URL', () => {
    assert.deepEqual(matchAffiliateClickPath('/view/abc123'), { prefix: 'view', code: 'abc123' });
    assert.deepEqual(matchAffiliateClickPath('/go/edf0bf830883'), { prefix: 'go', code: 'edf0bf830883' });
    assert.deepEqual(matchAffiliateClickPath('/details/x'), { prefix: 'details', code: 'x' });
});

test('matchAffiliateClickPath: accepts all six allow-listed prefixes', () => {
    for (const prefix of AFFILIATE_PROXY_PREFIXES) {
        const m = matchAffiliateClickPath(`/${prefix}/abc`);
        assert.deepEqual(m, { prefix, code: 'abc' });
    }
});

test('matchAffiliateClickPath: null on unknown prefix (locale segment, etc.)', () => {
    // These would all fall through to the normal page routing.
    assert.equal(matchAffiliateClickPath('/fr/le-colisee'), null);
    assert.equal(matchAffiliateClickPath('/en/rome'), null);
    assert.equal(matchAffiliateClickPath('/admin/dashboard'), null);
});

test('matchAffiliateClickPath: null on deeper URLs', () => {
    // 3+ segments → never a click URL.
    assert.equal(matchAffiliateClickPath('/view/abc/extra'), null);
    assert.equal(matchAffiliateClickPath('/fr/visit/abc'), null);
});

test('matchAffiliateClickPath: null on missing code', () => {
    assert.equal(matchAffiliateClickPath('/view/'), null);
    assert.equal(matchAffiliateClickPath('/view'), null);
});

test('matchAffiliateClickPath: null on root and empty', () => {
    assert.equal(matchAffiliateClickPath('/'), null);
    assert.equal(matchAffiliateClickPath(''), null);
});

// ──────────────────────────────────────────────
// sendClickEvent — beacon shape
// ──────────────────────────────────────────────

test('sendClickEvent: POSTs JSON with keepalive', async () => {
    const captured: { url: string; init: RequestInit }[] = [];
    await withFakeFetch((url, init) => {
        captured.push({ url, init: init ?? {} });
        return new Response(null, { status: 204 });
    }, async () => {
        const r = await sendClickEvent('http://cms.test/api/v1/events/clicks', {
            code: 'abc123def456',
            click_id: '01J8ZK4N2QW3E4R5T6Y7U8I9O0',
            website_id: 3,
            account_id: 1,
            placement: 'comparison_table',
            country: 'FR',
            referer_path: '/fr/le-colisee',
            geo_rule_idx: -1,
        });
        assert.equal(r.status, 204);
        assert.equal(captured.length, 1, 'fetch was called once');
        const call = captured[0];
        assert.equal(call.url, 'http://cms.test/api/v1/events/clicks');
        assert.equal(call.init.method, 'POST');
        assert.equal(call.init.keepalive, true, 'keepalive enabled for redirect survival');

        const body = JSON.parse(String(call.init.body));
        assert.equal(body.code, 'abc123def456');
        assert.equal(body.click_id, '01J8ZK4N2QW3E4R5T6Y7U8I9O0');
        assert.equal(body.website_id, 3);
        assert.equal(body.account_id, 1);
        assert.equal(body.placement, 'comparison_table');
        assert.equal(body.country, 'FR');
        assert.equal(body.referer_path, '/fr/le-colisee');
        assert.equal(body.geo_rule_idx, -1);
    });
});

// ──────────────────────────────────────────────
// redirectClick — the full 302 flow
// ──────────────────────────────────────────────

interface RedirectHarness {
    beacons: Array<Record<string, unknown>>;
    /** The `Authorization` header of each beacon, null when it carried none. */
    beaconAuthorizations: Array<string | null>;
    waitUntilCalls: Promise<unknown>[];
    restore: () => void;
}

/** Mocks fetch for both the map load and the beacon, and points the
 *  collector at a fake CMS via process.env (node:test runs without
 *  Vite, so import.meta.env is absent and the env fallback engages). */
function mockRedirectWorld(map: unknown): RedirectHarness {
    __resetLinkMapCache();
    __resetSearchMapCache();
    const originalFetch = globalThis.fetch;
    const originalApiUrl = process.env.FOUNDRY_API_URL;
    process.env.FOUNDRY_API_URL = 'http://cms.test/api/v1';

    const harness: RedirectHarness = {
        beacons: [],
        beaconAuthorizations: [],
        waitUntilCalls: [],
        restore: () => {
            globalThis.fetch = originalFetch;
            if (originalApiUrl === undefined) {
                delete process.env.FOUNDRY_API_URL;
            } else {
                process.env.FOUNDRY_API_URL = originalApiUrl;
            }
            __resetLinkMapCache();
            __resetSearchMapCache();
        },
    };

    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        const href = String(url);
        if (href.endsWith('/_data/links.json')) {
            if (map === null) {
                throw new Error('origin down');
            }
            return new Response(JSON.stringify(map), { status: 200 });
        }
        if (href.endsWith('/_data/search-map.json')) {
            // This world models a site WITHOUT meta-search: the file
            // was never published, so unknown codes must keep 404ing.
            return new Response('not found', { status: 404 });
        }
        if (href.includes('/events/clicks')) {
            harness.beacons.push(JSON.parse(String(init?.body)));
            harness.beaconAuthorizations.push(new Headers(init?.headers).get('authorization'));
            return new Response(null, { status: 204 });
        }
        throw new Error(`unexpected fetch: ${href}`);
    }) as typeof fetch;

    return harness;
}

function redirectMap() {
    return {
        version: 2,
        generated_at: '2026-09-05T00:00:00Z',
        site: { slug: 'site-a', id: 3 },
        links: {
            abc123def456: {
                default: { account_id: 1, url: 'https://partner.test/?pid=P00123&subid={subid}' },
                geo_rules: [
                    { match: ['US', 'CA'], account_id: 2, url: 'https://partner.test/us?u1=%7Bsubid%7D' },
                ],
            },
            nosubid00001: {
                default: { account_id: 4, url: 'https://nosubid.test/deal' },
            },
        },
    };
}

test('redirectClick: 302 whose subid equals the beacon click_id, placement stripped', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        const response = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456?p=comparison_table&b=42&z=title', {
                headers: {
                    'user-agent': BROWSER_UA,
                    referer: 'https://site-a.test/fr/le-colisee?utm=x',
                },
            }),
            waitUntil: (promise) => world.waitUntilCalls.push(promise),
        });

        assert.equal(response.status, 302);
        const location = response.headers.get('Location') ?? '';
        assert.ok(location.startsWith('https://partner.test/?pid=P00123&subid='), location);
        const subid = location.slice('https://partner.test/?pid=P00123&subid='.length);
        assert.match(subid, ULID_REGEX, 'the injected subid is a valid ULID');
        assert.ok(!location.includes('{subid}'), 'template token fully replaced');
        assert.ok(!location.includes('p=comparison_table'), '?p= never reaches the partner');
        assert.ok(!location.includes('z=title') && !location.includes('b=42'), 'neither do the zone and the block');

        // Pinned headers — the pair the whole cloaking story rests on.
        assert.equal(response.headers.get('Referrer-Policy'), 'origin');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');

        // Beacon carries the SAME ulid, plus the placement and context.
        assert.equal(world.beacons.length, 1);
        const beacon = world.beacons[0];
        assert.equal(beacon.click_id, subid, 'Location subid == beacon click_id');
        assert.equal(beacon.code, 'abc123def456');
        assert.equal(beacon.placement, 'comparison_table');
        assert.equal(beacon.zone, 'title');
        assert.equal(beacon.page_block_id, 42);
        assert.equal(beacon.website_id, 3);
        assert.equal(beacon.account_id, 1);
        assert.equal(beacon.referer_path, '/fr/le-colisee');
        assert.equal(beacon.referer_host, 'site-a.test');
        assert.equal(beacon.ua_family, 'Chrome');
        assert.equal(beacon.user_agent, BROWSER_UA, 'the raw agent goes beside its family');
        assert.equal(beacon.geo_rule_idx, -1);

        // On Cloudflare the beacon promise must be handed to waitUntil.
        assert.equal(world.waitUntilCalls.length, 1, 'waitUntil received the beacon promise');
        assert.ok(world.waitUntilCalls[0] instanceof Promise);
    } finally {
        world.restore();
    }
});

test('redirectClick: geo rule wins, encoded subid injected, account attributed', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        const response = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456?p=ticket_shelf', {
                headers: { 'cf-ipcountry': 'US' },
            }),
        });

        const location = response.headers.get('Location') ?? '';
        assert.ok(location.startsWith('https://partner.test/us?u1='), location);
        const subid = location.slice('https://partner.test/us?u1='.length);
        assert.match(subid, ULID_REGEX, 'percent-encoded token also injected');

        const beacon = world.beacons[0];
        assert.equal(beacon.country, 'US');
        assert.equal(beacon.account_id, 2);
        assert.equal(beacon.geo_rule_idx, 0);
        assert.equal(beacon.placement, 'ticket_shelf');
    } finally {
        world.restore();
    }
});

test('redirectClick: URL without subid support redirects untouched', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        const response = await redirectClick({
            code: 'nosubid00001',
            ...clickArgs('https://site-a.test/go/nosubid00001'),
        });
        assert.equal(response.headers.get('Location'), 'https://nosubid.test/deal');
        // The click is still recorded — the subid just can't travel.
        assert.equal(world.beacons.length, 1);
        assert.equal(world.beacons[0].account_id, 4);
        assert.equal(world.beacons[0].placement, null, 'no ?p= → null placement');
    } finally {
        world.restore();
    }
});

test('redirectClick: unknown ?p= collapses to null, never forwarded', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        const response = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456?p=totally_bogus'),
        });
        assert.equal(response.status, 302);
        assert.ok(!(response.headers.get('Location') ?? '').includes('bogus'));
        assert.equal(world.beacons[0].placement, null);
    } finally {
        world.restore();
    }
});

test('redirectClick: 503 when no link map has ever loaded', async () => {
    const world = mockRedirectWorld(null);
    try {
        const response = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456'),
        });
        assert.equal(response.status, 503);
        assert.equal(world.beacons.length, 0, 'no beacon without a resolvable target');
    } finally {
        world.restore();
    }
});

test('redirectClick: 404 on unknown code', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        const response = await redirectClick({
            code: 'doesnotexist',
            ...clickArgs('https://site-a.test/go/doesnotexist'),
        });
        assert.equal(response.status, 404);
        assert.equal(world.beacons.length, 0);
    } finally {
        world.restore();
    }
});

/** Serves a swappable link map plus a 204 for any beacon, so refresh
 *  scenarios (map replaced / map gone bad between clicks) can be
 *  driven without rebuilding the whole harness per state. */
function mockSwappableMap(initial: unknown): { set: (map: unknown) => void; restore: () => void } {
    __resetLinkMapCache();
    __resetSearchMapCache();
    const originalFetch = globalThis.fetch;
    let currentMap = initial;
    globalThis.fetch = (async (url: RequestInfo | URL) => {
        if (String(url).endsWith('/_data/links.json')) {
            return new Response(JSON.stringify(currentMap), { status: 200 });
        }
        if (String(url).endsWith('/_data/search-map.json')) {
            return new Response('not found', { status: 404 });
        }
        return new Response(null, { status: 204 });
    }) as typeof fetch;

    return {
        set: (map: unknown) => {
            currentMap = map;
        },
        restore: () => {
            globalThis.fetch = originalFetch;
            __resetLinkMapCache();
            __resetSearchMapCache();
        },
    };
}

test('redirectClick: an emptied map turns a served code into a 404, never a stale 302 or 503', async () => {
    const world = mockSwappableMap(redirectMap());
    try {
        const before = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456'),
        });
        assert.equal(before.status, 302);

        // The link is disabled CMS-side: the next publish ships a map
        // with zero links — in the legacy `[]` spelling for good measure.
        world.set({ generated_at: '2026-09-06T00:00:00Z', site: { slug: 'site-a', id: 3 }, links: [] });
        __expireLinkMapCache();

        const after = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456'),
        });
        assert.equal(after.status, 404, 'a disabled code must 404 — not keep 302ing, not 503');
    } finally {
        world.restore();
    }
});

test('redirectClick: malformed refresh keeps redirecting from the previous map', async () => {
    const world = mockSwappableMap(redirectMap());
    try {
        const before = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456'),
        });
        assert.equal(before.status, 302);

        // A half-written links.json: the entry exists but carries no
        // default target — accepting it would make injectSubId throw
        // on `undefined.replace`.
        world.set({ generated_at: 'x', site: { slug: 'site-a', id: 3 }, links: { abc123def456: {} } });
        __expireLinkMapCache();

        const after = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456'),
        });
        assert.equal(after.status, 302, 'the previous good map keeps serving');
        assert.ok(
            (after.headers.get('Location') ?? '').startsWith('https://partner.test/?pid=P00123&subid='),
            'redirect target still comes from the last valid map',
        );
    } finally {
        world.restore();
    }
});

test('redirectClick: v1 map entries still redirect (account_id null)', async () => {
    const world = mockRedirectWorld({
        generated_at: '2026-01-01T00:00:00Z',
        site: { slug: 'site-a', id: 3 },
        links: {
            legacycode01: { default: { platform_id: 9, url: 'https://legacy.test/x?subid={subid}' } },
        },
    });
    try {
        const response = await redirectClick({
            code: 'legacycode01',
            ...clickArgs('https://site-a.test/go/legacycode01'),
        });
        assert.equal(response.status, 302);
        assert.match(
            response.headers.get('Location') ?? '',
            /^https:\/\/legacy\.test\/x\?subid=[0-7][0-9A-HJKMNP-TV-Z]{25}$/,
        );
        assert.equal(world.beacons[0].account_id, null);
    } finally {
        world.restore();
    }
});

test('redirectClick: no collector configured → redirect still works, no beacon', async () => {
    const world = mockRedirectWorld(redirectMap());
    delete process.env.FOUNDRY_API_URL;
    try {
        const response = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456'),
            waitUntil: (promise) => world.waitUntilCalls.push(promise),
        });
        assert.equal(response.status, 302);
        assert.equal(world.beacons.length, 0);
        assert.equal(world.waitUntilCalls.length, 0);
    } finally {
        world.restore();
    }
});

// ─── Click zone and block carried by the link ────────────────────

test('affiliateHref: a link rendered in a block names it', () => {
    assert.equal(affiliateHref({ code: 'abc' }, { proxy: 'go', blockId: 42 }, 'ticket_shelf'), '/go/abc?p=ticket_shelf&b=42');
    assert.equal(affiliateHref({ code: 'abc' }, { proxy: 'go' }, 'ticket_shelf'), '/go/abc?p=ticket_shelf');
    assert.equal(affiliateHref({ code: 'abc' }, 'go', 'ticket_shelf'), '/go/abc?p=ticket_shelf');
});

test('zonedHref: the zone is added to a tracked link only', () => {
    assert.equal(zonedHref('/go/abc?p=ticket_shelf&b=42', 'title'), '/go/abc?p=ticket_shelf&b=42&z=title');
    assert.equal(zonedHref('https://partner.test/offer', 'image'), 'https://partner.test/offer');
    assert.equal(zonedHref(null, 'card'), null);
});

test('parseClickZone / parseBlockId: anything unknown is no zone, no block', () => {
    assert.equal(parseClickZone('button'), 'button');
    assert.equal(parseClickZone('footer'), null);
    assert.equal(parseClickZone(null), null);
    assert.equal(parseBlockId('42'), 42);
    assert.equal(parseBlockId('4x2'), null);
    assert.equal(parseBlockId('-1'), null);
    assert.equal(parseBlockId(null), null);
});

// ─── Redirector closed to crawlers ───────────────────────────────

/** Counts every outgoing fetch on top of a mocked world: a refused
 *  crawler must trigger none (no map load, no beacon). */
function countFetches(): { count: number } {
    const counter = { count: 0 };
    const mocked = globalThis.fetch;
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
        counter.count++;
        return mocked(...args);
    }) as typeof fetch;
    return counter;
}

/** The refusal a crawler and an agentless request share: an empty 403,
 *  nothing loaded, nothing minted, nothing sent. */
async function assertRefused(response: Response, world: RedirectHarness, fetches: { count: number }, name: string): Promise<void> {
    assert.equal(response.status, 403, name);
    assert.equal(response.headers.get('Location'), null, name);
    assert.equal(await response.text(), '', name);
    assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow', name);
    assert.equal(response.headers.get('Cache-Control'), 'no-store', name);
    assert.equal(world.beacons.length, 0, name);
    assert.equal(world.waitUntilCalls.length, 0, name);
    assert.equal(fetches.count, 0, `${name}: nothing is loaded or sent`);
}

test('redirectClick: a declared crawler gets an empty 403, no click id, no beacon, no partner address', async () => {
    for (const [name, ua] of Object.entries(CRAWLER_AGENTS)) {
        const world = mockRedirectWorld(redirectMap());
        const fetches = countFetches();
        try {
            const response = await redirectClick({
                code: 'abc123def456',
                ...clickArgs('https://site-a.test/go/abc123def456?p=comparison_table', {
                    headers: { 'user-agent': ua, 'cf-ipcountry': 'US' },
                }),
                waitUntil: (promise) => world.waitUntilCalls.push(promise),
            });

            await assertRefused(response, world, fetches, name);
        } finally {
            world.restore();
        }
    }
});

test('redirectClick: a crawler gets the same 403 for an unknown code and with no link map', async () => {
    for (const map of [redirectMap(), null]) {
        const world = mockRedirectWorld(map);
        try {
            const response = await redirectClick({
                code: 'unknown00000',
                ...clickArgs('https://site-a.test/go/unknown00000', {
                    headers: { 'user-agent': CRAWLER_AGENTS.googlebotDesktop },
                }),
            });
            assert.equal(response.status, 403);
            assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
        } finally {
            world.restore();
        }
    }
});

test('redirectClick: visitors and assistants keep the 302 and the click, tagged noindex, nofollow', async () => {
    const served = [
        ...Object.entries(BROWSER_AGENTS).map(([name, [ua, family]]): [string, string, string] => [name, ua, family]),
        ...Object.entries(ASSISTANT_AGENTS).map(([name, ua]): [string, string, string] => [name, ua, 'Assistant']),
    ];
    for (const [name, ua, family] of served) {
        const world = mockRedirectWorld(redirectMap());
        try {
            const response = await redirectClick({
                code: 'abc123def456',
                ...clickArgs('https://site-a.test/go/abc123def456?p=cta', {
                    headers: { 'user-agent': ua },
                }),
            });

            assert.equal(response.status, 302, name);
            const location = response.headers.get('Location') ?? '';
            assert.ok(location.startsWith('https://partner.test/?pid=P00123&subid='), name);
            assert.equal(response.headers.get('Referrer-Policy'), 'origin', name);
            assert.equal(response.headers.get('Cache-Control'), 'no-store', name);
            assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow', name);
            assert.equal(world.beacons.length, 1, name);
            assert.equal(world.beacons[0].ua_family, family, name);
            assert.equal(world.beacons[0].user_agent, ua, name);
            assert.equal(world.beacons[0].click_id, location.split('subid=')[1], name);
        } finally {
            world.restore();
        }
    }
});

test('rawUserAgent: the agent as sent, cut to the 512 characters the collector stores', () => {
    assert.equal(rawUserAgent(BROWSER_UA), BROWSER_UA);
    assert.equal(rawUserAgent(null), null);
    assert.equal(rawUserAgent(''), null);
    assert.equal(rawUserAgent('a'.repeat(512)), 'a'.repeat(512));
    assert.equal(rawUserAgent(`${'a'.repeat(512)}tail`), 'a'.repeat(512));
});

test('redirectClick: an over-long agent reaches the beacon truncated, its family read from the whole', async () => {
    const longAgent = `${BROWSER_UA} ${'x'.repeat(600)}`;
    const world = mockRedirectWorld(redirectMap());
    try {
        const response = await redirectClick({
            code: 'abc123def456',
            ...clickArgs('https://site-a.test/go/abc123def456?p=cta', {
                headers: { 'user-agent': longAgent },
            }),
        });

        assert.equal(response.status, 302);
        assert.equal(world.beacons.length, 1);
        assert.equal(world.beacons[0].user_agent, longAgent.slice(0, 512));
        assert.equal(String(world.beacons[0].user_agent).length, 512);
        assert.equal(world.beacons[0].ua_family, 'Chrome');
    } finally {
        world.restore();
    }
});

test('redirectClick: a request with no agent, or an empty one, is refused like a crawler', async () => {
    const agentless: Array<[name: string, headers: Record<string, string>]> = [
        ['no header', {}],
        ['empty header', { 'user-agent': '' }],
        ['blank header', { 'user-agent': '   ' }],
    ];
    for (const [name, headers] of agentless) {
        const world = mockRedirectWorld(redirectMap());
        const fetches = countFetches();
        try {
            const href = 'https://site-a.test/go/abc123def456?p=cta';
            const response = await redirectClick({
                code: 'abc123def456',
                request: new Request(href, { headers }),
                url: new URL(href),
                waitUntil: (promise) => world.waitUntilCalls.push(promise),
            });

            await assertRefused(response, world, fetches, name);
        } finally {
            world.restore();
        }
    }
});

test('redirectClick: 404 and 503 answers carry the tag too', async () => {
    const cases: Array<[map: unknown, code: string, status: number]> = [
        [redirectMap(), 'unknown00000', 404],
        [null, 'abc123def456', 503],
    ];
    for (const [map, code, status] of cases) {
        const world = mockRedirectWorld(map);
        try {
            const response = await redirectClick({ code, ...clickArgs(`https://site-a.test/go/${code}`) });
            assert.equal(response.status, status);
            assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow', String(status));
        } finally {
            world.restore();
        }
    }
});

// ─── The beacon on a protected channel: secret, visitor address, time ───

/** Runs `fn` with the settings of a deployment, restored afterwards whatever happens. */
async function withSettings(settings: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
    const saved = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
    const apply = (values: Record<string, string | undefined>): void => {
        for (const [name, value] of Object.entries(values)) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    };
    apply(settings);
    try {
        await fn();
    } finally {
        apply(saved);
    }
}

async function clickOnce(world: RedirectHarness, headers: Record<string, string> = {}): Promise<void> {
    const response = await redirectClick({
        code: 'abc123def456',
        ...clickArgs('https://site-a.test/go/abc123def456', { headers }),
        clientAddress: headers['cf-connecting-ip'] ?? null,
        waitUntil: (promise) => world.waitUntilCalls.push(promise),
    });
    assert.equal(response.status, 302);
    await Promise.all(world.waitUntilCalls);
}

test('redirectClick: over https the beacon carries the secret, the visitor address and the time of the click', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        await withSettings({
            FOUNDRY_EVENTS_URL: 'https://relay.example/events',
            FOUNDRY_CONTACT_SECRET: 'worker-secret-of-this-website',
            TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip',
        }, async () => {
            const before = Math.floor(Date.now() / 1000);
            await clickOnce(world, { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1' });

            assert.deepEqual(world.beaconAuthorizations, ['Bearer worker-secret-of-this-website']);
            assert.equal(world.beacons[0].ip, '203.0.113.9', 'the address the edge vouches for, not one the visitor wrote');
            assert.equal(world.beacons[0].website_id, 3);
            const at = world.beacons[0].occurred_at as number;
            assert.ok(Number.isInteger(at) && at >= before && at <= before + 5, `occurred_at is now, in seconds (${at})`);
        });
    } finally {
        world.restore();
    }
});

test('redirectClick: the secret and the visitor address never leave over plain http', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        await withSettings({
            FOUNDRY_EVENTS_URL: 'http://relay.example/events',
            FOUNDRY_CONTACT_SECRET: 'worker-secret-of-this-website',
            TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip',
        }, async () => {
            await clickOnce(world, { 'cf-connecting-ip': '203.0.113.9' });

            assert.deepEqual(world.beaconAuthorizations, [null]);
            assert.ok(!('ip' in world.beacons[0]), 'no address in a beacon that carries no secret');
            assert.equal(world.beacons.length, 1, 'the click is still reported, as before');
        });
    } finally {
        world.restore();
    }
});

test('redirectClick: without a secret the beacon is the one a Node server always sent', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        await withSettings({
            FOUNDRY_EVENTS_URL: 'https://relay.example/events',
            FOUNDRY_CONTACT_SECRET: undefined,
            TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip',
        }, async () => {
            await clickOnce(world, { 'cf-connecting-ip': '203.0.113.9' });

            assert.deepEqual(world.beaconAuthorizations, [null]);
            assert.ok(!('ip' in world.beacons[0]));
        });
    } finally {
        world.restore();
    }
});

test('redirectClick: a deployment that names no trusted address sends none, never a header the visitor wrote', async () => {
    const world = mockRedirectWorld(redirectMap());
    try {
        await withSettings({
            FOUNDRY_EVENTS_URL: 'https://relay.example/events',
            FOUNDRY_CONTACT_SECRET: 'worker-secret-of-this-website',
            TRUSTED_CLIENT_IP_HEADER: undefined,
        }, async () => {
            await clickOnce(world, { 'x-forwarded-for': '198.51.100.1' });

            assert.deepEqual(world.beaconAuthorizations, ['Bearer worker-secret-of-this-website']);
            assert.equal(world.beacons[0].ip, null);
        });
    } finally {
        world.restore();
    }
});

test('sendClickEvent: a redirect is never followed, so the secret is never replayed elsewhere', async () => {
    let seen: RequestInit = {};
    await withFakeFetch((_url, init) => {
        seen = init ?? {};
        return new Response(null, { status: 204 });
    }, async () => {
        await sendClickEvent('https://relay.example/events/clicks', { code: 'abc123def456', click_id: '01J8ZK4N2QW3E4R5T6Y7U8I9O0' }, 's3cret');
        assert.equal(seen.redirect, 'manual');
        assert.equal(new Headers(seen.headers).get('authorization'), 'Bearer s3cret');
    });
});
