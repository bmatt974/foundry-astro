/**
 * Affiliate-link resolver helpers used by `lib/affiliate-redirect.ts`.
 *
 * The `links.json` file is produced per-site by Foundry's
 * `affiliate:push-link-maps` artisan command (see CMS-side
 * LinkMapBuilder / LinkMapPublisher) and served same-origin at
 * `/_data/links.json`. The redirect endpoint reads it, matches the
 * public `code` segment, applies geo routing if present, mints the
 * click ULID, injects it as the partner subid, and 302s to the
 * resolved partner URL.
 *
 * Same-origin storage is what keeps the affiliate stack adapter-
 * agnostic: any provider that serves static files plus a thin SSR
 * endpoint (a Cloudflare Worker, Vercel Edge, Netlify
 * Functions, Node) can do this without provider-specific KV bindings.
 */

export interface LinkTarget {
    /** Foundry affiliate account id used to resolve this URL —
     *  surfaced to the collector so the dashboard can pivot by
     *  program/account. Optional: v1 maps carried `platform_id`
     *  instead, which this consumer deliberately ignores. */
    account_id?: number | null;
    /** Fully resolved deep link, template placeholders already filled
     *  per-site at LinkMapBuilder time — except `{subid}`, which the
     *  redirector fills per click (see `injectSubId`). */
    url: string;
}

export interface LinkGeoRule extends LinkTarget {
    /** Uppercase ISO 3166-1 alpha-2 codes the rule matches. */
    match: string[];
}

export interface LinkEntry {
    default: LinkTarget;
    geo_rules?: LinkGeoRule[];
}

export interface LinkMap {
    /** 2 for maps keyed by `code` with `account_id` targets. Absent on
     *  legacy v1 maps — tolerated, the shared fields still resolve. */
    version?: number;
    generated_at?: string;
    site: { slug: string; id: number };
    links: Record<string, LinkEntry>;
}

/**
 * Stale-while-error cache. One map per Node worker; the file is small
 * and the CDN cache absorbs the load, so N independent caches in a
 * multi-worker deploy are fine.
 *
 *   - fresh (< 60s): served without a network round-trip;
 *   - expired: one refresh attempt — on failure the LAST VALID map
 *     keeps being served and refreshes pause for 15s (a broken deploy
 *     or a CDN hiccup must not turn every click into a 503);
 *   - cold start with no valid map: null → caller answers 503, retry
 *     also throttled to one attempt per 15s.
 */
let cached: { data: LinkMap; freshUntil: number } | null = null;
let retryAt = 0;

const CACHE_TTL_MS = 60_000;
const RETRY_AFTER_ERROR_MS = 15_000;

/**
 * How a per-site data file is read. The default is a plain same-origin
 * request; an edge worker passes its static-assets binding instead
 * (`src/edge/worker.ts`), so the file is read from the deployment the
 * worker belongs to and not through the public network.
 */
export type AssetFetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** The default reader: a same-origin request, resolved at call time. */
export const fetchSameOrigin: AssetFetcher = (url, init) => fetch(url, init);

export async function loadLinkMap(origin: string, fetchAsset: AssetFetcher = fetchSameOrigin): Promise<LinkMap | null> {
    const now = Date.now();
    if (cached && cached.freshUntil > now) {
        return cached.data;
    }
    if (retryAt > now) {
        return cached?.data ?? null;
    }

    try {
        const r = await fetchAsset(`${origin}/_data/links.json`, { cache: 'no-store' });
        if (!r.ok) {
            throw new Error(`links.json returned ${r.status}`);
        }
        const data = parseLinkMap(await r.json());
        cached = { data, freshUntil: now + CACHE_TTL_MS };
        retryAt = 0;
        return data;
    } catch {
        retryAt = now + RETRY_AFTER_ERROR_MS;
        return cached?.data ?? null;
    }
}

/**
 * Minimal shape validation — a response that is not a plausible link
 * map (error page cached by a proxy, truncated JSON, …) must never
 * clobber the last valid map, so it throws into the stale-while-error
 * path above. Unknown extra fields pass through untouched: the map is
 * produced by a newer backend more often than this worker redeploys.
 */
function parseLinkMap(raw: unknown): LinkMap {
    if (!raw || typeof raw !== 'object') {
        throw new Error('link map: not an object');
    }
    const map = raw as Record<string, unknown>;
    const site = map.site as { id?: unknown } | undefined;
    if (!site || typeof site !== 'object' || typeof site.id !== 'number') {
        throw new Error('link map: missing site.id');
    }
    if (Array.isArray(map.links)) {
        // Legacy exports spelled an empty links set `[]` (PHP array
        // json_encode). Zero links is a VALID map — every code answers
        // 404, not 503 — so accept it as the empty object.
        if (map.links.length > 0) {
            throw new Error('link map: links must be an object');
        }
        map.links = {};
    }
    if (!map.links || typeof map.links !== 'object') {
        throw new Error('link map: missing links object');
    }
    for (const [code, entry] of Object.entries(map.links as Record<string, unknown>)) {
        assertLinkEntry(code, entry);
    }
    return raw as LinkMap;
}

/**
 * Entry-shape guard for `parseLinkMap`: only what the redirector
 * consumes is checked (`default.url`; per geo_rule, `match` + `url`),
 * unknown fields pass untouched. One malformed entry rejects the WHOLE
 * payload — a half-written links.json must fail the refresh (the
 * stale-while-error cache keeps the last good map) rather than replace
 * it and start throwing inside `injectSubId` at click time.
 */
function assertLinkEntry(code: string, entry: unknown): void {
    if (!entry || typeof entry !== 'object') {
        throw new Error(`link map: entry ${code} is not an object`);
    }
    const { default: fallback, geo_rules: geoRules } = entry as {
        default?: unknown;
        geo_rules?: unknown;
    };
    if (!isLinkTarget(fallback)) {
        throw new Error(`link map: entry ${code} lacks a default.url`);
    }
    if (geoRules == null) {
        return;
    }
    if (!Array.isArray(geoRules)) {
        throw new Error(`link map: entry ${code} geo_rules is not an array`);
    }
    for (const rule of geoRules) {
        if (!isLinkTarget(rule) || !Array.isArray((rule as { match?: unknown }).match)) {
            throw new Error(`link map: entry ${code} has a malformed geo_rule`);
        }
    }
}

/** A target is usable iff it carries a non-empty string `url`. */
function isLinkTarget(target: unknown): boolean {
    if (!target || typeof target !== 'object') {
        return false;
    }
    const url = (target as { url?: unknown }).url;
    return typeof url === 'string' && url.length > 0;
}

/** Test-only — drops the in-memory cache so each test starts clean. */
export function __resetLinkMapCache(): void {
    cached = null;
    retryAt = 0;
}

/** Test-only — expires the cached map (keeps its data) so the next
 *  call attempts a refresh, exercising the stale-while-error path. */
export function __expireLinkMapCache(): void {
    if (cached) {
        cached.freshUntil = 0;
    }
    retryAt = 0;
}

/**
 * CDN geo headers, one per platform. Order matters only as a
 * tie-break — in practice exactly one of these is set per provider.
 *
 *   Cloudflare Pages / Workers : cf-ipcountry
 *   Vercel Edge Functions      : x-vercel-ip-country
 *   Netlify Edge Functions     : x-nf-country
 *   AWS CloudFront / Lambda@Edge: cloudfront-viewer-country
 */
const COUNTRY_HEADERS = [
    'cf-ipcountry',
    'x-vercel-ip-country',
    'x-nf-country',
    'cloudfront-viewer-country',
] as const;

/**
 * Normalise a raw country claim (CDN header, GeoIP db field) to an
 * uppercase ISO 3166-1 alpha-2 code, or null when it doesn't look
 * like one — the single validation both geo channels go through.
 */
export function normaliseCountry(raw: string | null | undefined): string | null {
    if (!raw) {
        return null;
    }
    const cc = raw.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(cc) ? cc : null;
}

/**
 * Resolve a visitor's country from whichever CDN geo header the
 * current platform exposes. Returns the uppercase ISO 3166-1 alpha-2
 * code, or null when the platform exposes nothing (dev, self-hosted,
 * weird proxy stack) — the caller may then fall back to the local
 * GeoIP db (lib/geoip.ts).
 */
export function getVisitorCountry(headers: Headers): string | null {
    for (const name of COUNTRY_HEADERS) {
        const country = normaliseCountry(headers.get(name));
        if (country) {
            return country;
        }
    }
    return null;
}

export interface ResolvedTarget extends LinkTarget {
    /** Index into `entry.geo_rules` that matched, or -1 for default. */
    geo_rule_idx: number;
}

/**
 * Pick the right target for the visitor's country. Falls back to the
 * entry's `default` when no geo_rule matches, or when no country was
 * resolved (visitor on a dev server, unknown proxy, …).
 */
export function pickTarget(entry: LinkEntry, country: string | null): ResolvedTarget {
    if (country && entry.geo_rules) {
        for (let i = 0; i < entry.geo_rules.length; i++) {
            const rule = entry.geo_rules[i];
            if (rule.match.includes(country)) {
                return { ...rule, geo_rule_idx: i };
            }
        }
    }
    return { ...entry.default, geo_rule_idx: -1 };
}

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Mint the click id — a spec-compliant ULID (48-bit millisecond
 * timestamp + 80 bits of CSPRNG randomness, Crockford base32, 26
 * uppercase chars). This exact string is the click's PK in Foundry
 * AND the subid the partner echoes back at conversion time, which is
 * what lets Phase 3 join conversions to clicks with zero mapping
 * tables. Must satisfy Laravel's `Str::isUlid()`:
 * `/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i`.
 *
 * `globalThis.crypto` is available on Node ≥ 19 and every edge
 * runtime — no import needed, so this file stays dependency-free.
 */
export function generateClickUlid(): string {
    let time = Date.now();
    const chars = new Array<string>(26);
    for (let i = 9; i >= 0; i--) {
        chars[i] = CROCKFORD_ALPHABET[time % 32];
        time = Math.floor(time / 32);
    }

    const bytes = new Uint8Array(10);
    globalThis.crypto.getRandomValues(bytes);
    let acc = 0;
    let accBits = 0;
    let pos = 10;
    for (const byte of bytes) {
        acc = (acc << 8) | byte;
        accBits += 8;
        while (accBits >= 5) {
            chars[pos++] = CROCKFORD_ALPHABET[(acc >>> (accBits - 5)) & 31];
            accBits -= 5;
        }
    }
    return chars.join('');
}

/**
 * Replace every `{subid}` token in a partner URL with the click id.
 * Handles the literal form and the percent-encoded one (`%7Bsubid%7D`)
 * in any casing — LinkMapBuilder templates the URL, and depending on
 * where the placeholder sits (path vs query) PHP's urlencode may have
 * encoded the braces. Multi-occurrence by design: some networks want
 * the subid in two params.
 *
 * A URL without the token passes through untouched (network without
 * subid support — surfaced by the CMS Config-issues widget, not an
 * error here). Any OTHER `{placeholder}` is left alone: an unresolved
 * template is a backend bug the click must not paper over.
 */
export function injectSubId(url: string, subid: string): string {
    return url.replace(/(\{|%7B)subid(\}|%7D)/gi, subid);
}

/**
 * Pull the host and path out of a Referer header value, dropping the
 * visitor's query strings and fragments. The host feeds "which sites
 * send us traffic" dashboards without leaking the visitor's full
 * browsing context; the path names the content page that hosted the
 * click — combined with `website_id`, Foundry resolves it to a
 * `page_id` best-effort. Null on missing / malformed referer — never
 * throws.
 */
export function parseReferer(
    referer: string | null,
): { host: string | null; path: string | null } | null {
    if (!referer) {
        return null;
    }
    try {
        const url = new URL(referer);
        return { host: url.host || null, path: url.pathname || null };
    } catch {
        return null;
    }
}

/**
 * Placement slugs the click may carry (`?p=` on the shortlink) —
 * mirrors the backend `App\Enums\Affiliate\Placement` exactly. The
 * emitting block parsers know where they are on the page; six months
 * from now "does GYG convert better in the comparator than in an
 * editorial CTA?" is a query, not a rebuild.
 *
 * Anything outside the allow-list collapses to null: the param is
 * attacker-reachable (it's a public URL), so it is validated here AND
 * revalidated server-side by the collector.
 */
const PLACEMENTS = [
    'comparison_table',
    'ticket_shelf',
    'quick_pick',
    'cta',
    'inline_link',
    'sidebar',
    'deal',
    'article',
    'meta_search',
    'official_source',
    'lead_ticket',
    'tier_essential',
    'tier_best',
    'tier_complete',
] as const;

export type Placement = (typeof PLACEMENTS)[number];

export function parsePlacement(raw: string | null): Placement | null {
    return PLACEMENTS.find((placement) => placement === raw) ?? null;
}

/** Query-param key carrying the placement slug on a shortlink —
 *  written by `affiliateHref`, read back by the redirector. */
export const PLACEMENT_PARAM = 'p';

/**
 * Where inside an offer card the click landed. A card is clickable as a
 * whole through several plain links to the same destination, one per
 * zone: the link itself says which, so the redirector counts it with no
 * script on the page. Mirror of PHP `App\Enums\Affiliate\ClickZone`.
 */
export const CLICK_ZONES = ['button', 'title', 'image', 'card'] as const;

export type ClickZone = (typeof CLICK_ZONES)[number];

export function parseClickZone(raw: string | null): ClickZone | null {
    return CLICK_ZONES.find((zone) => zone === raw) ?? null;
}

/** Query-param keys of the click zone and of the block the link sits
 *  in. Like `p`, read by the redirector and never sent to the partner. */
export const ZONE_PARAM = 'z';
export const BLOCK_PARAM = 'b';

/** The proxy prefix alone, or with the block the link is rendered in. */
export type LinkPlace = string | { proxy: string; blockId?: number | null };

/**
 * The same tracked link, said to be clicked in `zone`. An untracked
 * href (a raw partner URL, nothing) is returned as it is: only our own
 * redirector reads the parameter.
 */
export function zonedHref(href: string | null, zone: ClickZone): string | null {
    if (href === null || !href.startsWith('/') || !href.includes(`?${PLACEMENT_PARAM}=`)) {
        return href;
    }
    return `${href}&${ZONE_PARAM}=${zone}`;
}

/**
 * The CTA href a block parser should render for a payload entry —
 * `/{proxy}/{code}?p={placement}` when the AffiliateLinkGenerator has
 * minted a tracked link, the raw `partner_url` otherwise (legacy
 * content / external links not yet onboarded), null when neither
 * exists. The proxy prefix varies per website (`view` / `details` /
 * `info` / `visit` / `out` / `go`) — set by the CMS
 * `ExperimentsResolver`, read from `tenant.experiments.link_proxy_path`
 * by the calling theme. The same-origin path stays out of the
 * partner's Referer header (paired with `referrerpolicy="origin"` on
 * the link tag), keeping the tracker invisible to crawlers.
 *
 * `?p=` names the placement the calling parser KNOWS it renders — the
 * redirector reads it for the click beacon and strips it before the
 * partner 302. `code ?? click_id`: translations frozen before the
 * rename still ship `click_id` and stay clickable until re-draft —
 * that tolerance lives HERE and nowhere else.
 */
export function affiliateHref(
    entry: { code?: unknown; click_id?: unknown; partner_url?: unknown },
    place: LinkPlace,
    placement: Placement,
): string | null {
    const code = nonEmptyString(entry.code) ?? nonEmptyString(entry.click_id);
    if (code) {
        const proxy = typeof place === 'string' ? place : place.proxy;
        const blockId = typeof place === 'string' ? null : place.blockId ?? null;
        return `/${proxy}/${code}?${PLACEMENT_PARAM}=${placement}${blockId === null ? '' : `&${BLOCK_PARAM}=${blockId}`}`;
    }
    return nonEmptyString(entry.partner_url);
}

function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Assistants fetching a page because a PERSON asked them to: they
 * follow the link on behalf of a buyer, so they are served like a
 * visitor and counted apart (`Assistant`). Each token is the one the
 * vendor documents for user-initiated fetches:
 *
 *   - ChatGPT-User         https://platform.openai.com/docs/bots
 *   - Claude-User          https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler
 *   - Perplexity-User      https://docs.perplexity.ai/guides/bots
 *   - meta-externalfetcher https://developers.facebook.com/docs/sharing/webmasters/web-crawlers
 *   - MistralAI-User       https://docs.mistral.ai/robots
 *   - Google-Agent         https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent
 *
 * Google-Agent browses, fills a basket and books when a person asks
 * it to. Its documented agent is a full Chrome string ending in
 * `(compatible; Google-Agent; +https://developers.google.com/crawling/…)`:
 * without this entry the word "crawling" in that reference refuses a
 * buyer's agent. Google's other user-triggered fetchers (FeedFetcher,
 * Google-Read-Aloud, Google-Site-Verification…) stay crawlers.
 *
 * The same vendors' indexing and training agents (GPTBot,
 * OAI-SearchBot, ClaudeBot, Claude-Web, anthropic-ai, PerplexityBot,
 * meta-externalagent, MistralAI-Index, MistralAI-Training, cohere-ai)
 * are NOT here: they stay crawlers.
 *
 * The token must be a whole product token: at the start or after a
 * space or `;`, and followed by `/`, a space, `;`, `)` or the end.
 * Never inside another word (`NotChatGPT-UserBot`) nor inside a URL.
 */
const ASSISTANT_UA_PATTERN = /(?:^|[\s;])(?:ChatGPT-User|Claude-User|Perplexity-User|meta-externalfetcher|MistralAI-User|Google-Agent)(?=[/\s;)]|$)/i;

/**
 * The reference an agent advertises about itself: a parenthesised
 * `(+…)`, absolute or RELATIVE (Meta documents
 * `(+/documentation/sharing/webmasters/web-crawlers)`), a bare `+…`
 * (`+https://openai.com/bot`, `+Claude-User@anthropic.com`) or a plain
 * URL. The assistants' own references carry crawler words, so they are
 * set aside before an assistant is checked for crawler tokens.
 */
const UA_REFERENCE_PATTERN = /\(\+[^)]*\)|\+[^\s;)]+|https?:\/\/[^\s;)]*/gi;

/**
 * True when the agent is an assistant acting for a person. An agent
 * carrying BOTH an assistant token and a crawler token is a crawler:
 * refusing is the safe side.
 */
export function isAssistantUa(ua: string | null): boolean {
    if (!ua) {
        return false;
    }
    const withoutReferences = ua.replace(UA_REFERENCE_PATTERN, '');
    return ASSISTANT_UA_PATTERN.test(withoutReferences) && !matchesCrawlerPattern(withoutReferences);
}

/**
 * Agents that declare themselves as something other than a visitor's
 * browser (indexing, training, link previews, monitoring). Three groups:
 *
 *   - the generic crawler words. `bot` must end its word (`Googlebot/`,
 *     `bingbot;`, `AdsBot-Google`) and not be the tail of a device
 *     brand whose model name sits in real Android agents. The
 *     lookbehind `(?<!cu)` is that exemption list (`Cubot` today): a
 *     new brand ending in "bot" is added there, as `(?<!cu|xx)`;
 *   - declared fetchers whose name carries none of those words: search
 *     and safety agents, link-preview fetchers, headless browsers;
 *   - what only ever opens an agent string: bare HTTP libraries, and
 *     the preview fetchers of messaging apps. Those are anchored at the
 *     start on purpose: the IN-APP webviews of WhatsApp, Viber and the
 *     like are real visitors, whose agent is a `Mozilla/5.0 …` string
 *     that merely ENDS with the app token. Never match them by
 *     substring.
 *
 * Declared agents only: a crawler posing as a browser passes, and is
 * out of reach of anything reading the User-Agent.
 */
const CRAWLER_UA_PATTERNS: readonly RegExp[] = [
    /(?<!cu)bot(?![a-z])|crawl|spider|slurp/i,
    /facebookexternalhit|meta-externalagent|meta-webindexer|meta-externalads|anthropic-ai|Claude-Web|cohere-ai|MistralAI-Index|MistralAI-Training|Mediapartners-Google|Google-InspectionTool|GoogleOther|Google-Extended|Google-Read-Aloud|Google-Safety|Google Web Preview|Google-PageRenderer|Google-Site-Verification|Google Favicon|GoogleProducer|APIs-Google|FeedFetcher|BingPreview|Yeti\/|ia_archiver|SkypeUriPreview|Slack-ImgProxy|Embedly|Iframely|HeadlessChrome|Lighthouse|PhantomJS/i,
    /^(WhatsApp\/|Viber|curl|Wget|python-requests|python-httpx|Python-urllib|aiohttp|Go-http-client|okhttp|Apache-HttpClient|Java|libwww-perl|Scrapy|axios|node-fetch|node|undici|GuzzleHttp|Ruby|Faraday|PHP\/|Dalvik\/|PostmanRuntime|HTTrack)(?![a-z])/i,
];

/**
 * True when the agent names a crawler, a fetcher or an HTTP library.
 * An assistant acting for a person is not one. A missing agent is not
 * "recognized" here and returns false: the redirector refuses it on
 * its own.
 */
export function isCrawlerUa(ua: string | null): boolean {
    if (!ua || isAssistantUa(ua)) {
        return false;
    }
    return matchesCrawlerPattern(ua);
}

function matchesCrawlerPattern(ua: string): boolean {
    return CRAWLER_UA_PATTERNS.some((pattern) => pattern.test(ua));
}

/**
 * Best-effort UA family extraction. Avoids pulling a 500KB UA-parser
 * dep into every worker — a handful of regex covers ~95% of real
 * traffic, the long tail rolls up into "Other" without hurting the
 * dashboard. Order matters: assistants and crawlers come first because
 * Googlebot, Bingbot and the assistants ship `Chrome/` and `Safari/`
 * tokens, and Edge ships a Chrome UA so it must match before Chrome.
 * `EdgiOS/` and `CriOS/` are Edge and Chrome on iOS, which carry no
 * `Edg/` or `Chrome/` token.
 */
export function parseUaFamily(ua: string | null): string | null {
    if (!ua) {
        return null;
    }
    if (isAssistantUa(ua)) {
        return 'Assistant';
    }
    if (matchesCrawlerPattern(ua)) {
        return 'Bot';
    }
    if (/Edg(A|iOS)?\//.test(ua)) {
        return 'Edge';
    }
    if (/OPR\/|Opera\//.test(ua)) {
        return 'Opera';
    }
    if (/Chrome\/|CriOS\//.test(ua)) {
        return 'Chrome';
    }
    if (/Firefox\//.test(ua)) {
        return 'Firefox';
    }
    if (/Safari\//.test(ua)) {
        return 'Safari';
    }
    return 'Other';
}

/** Length of the collector's `user_agent` column. */
const USER_AGENT_MAX_LENGTH = 512;

/**
 * The agent as it was sent, cut to what the collector stores. It goes
 * beside `ua_family` so crawlers can be told apart more finely later
 * than the family allows. A header value holds no character outside
 * one byte, so cutting by length never splits one.
 */
export function rawUserAgent(ua: string | null): string | null {
    return ua ? ua.slice(0, USER_AGENT_MAX_LENGTH) : null;
}

export interface ClickEventPayload {
    /** The link's immutable public code (the `/go/{code}` segment). */
    code: string;
    /** The minted ULID — Foundry's click PK AND the partner subid. */
    click_id: string;
    website_id?: number | null;
    account_id?: number | null;
    placement?: Placement | null;
    /** Where in the card the click landed (`z`), when the link said so. */
    zone?: ClickZone | null;
    /** The block the clicked link sits in (`b`), when the link said so. */
    page_block_id?: number | null;
    country?: string | null;
    ua_family?: string | null;
    /** The raw User-Agent, truncated (`rawUserAgent`). */
    user_agent?: string | null;
    referer_host?: string | null;
    referer_path?: string | null;
    geo_rule_idx?: number | null;
    /** When the click happened, in Unix seconds: the receiving end may store it later. */
    occurred_at?: number | null;
    /**
     * The visitor's address as this deployment's edge vouches for it
     * (`lib/client-address.ts`). Sent ONLY with the secret, over a
     * channel that protects both: the receiving end hashes it and
     * never stores it. Without it a click is counted with no visitor.
     */
    ip?: string | null;
}

/**
 * Fire-and-forget beacon to the Foundry collector. Uses
 * `keepalive: true` so the request survives the 302 navigation the
 * worker is about to issue — even if the browser tears the page
 * down right after the click. The promise is intentionally not
 * awaited; the redirect must not wait on analytics. On Cloudflare the
 * caller MUST hand it to `ctx.waitUntil` or the runtime may cancel
 * the fetch when the Response returns.
 *
 * Returns the in-flight promise so the redirector can pass it to
 * `waitUntil` and tests can verify the call shape.
 *
 * `secret` is the one this server side shares with the receiving end
 * (`FOUNDRY_CONTACT_SECRET`), sent as a bearer token like the forms
 * do. The caller gives it only for an address a secret may travel to
 * (`resolveEventsUrl`). A redirect is never followed, so the secret is
 * never replayed elsewhere.
 */
export function sendClickEvent(
    collectorUrl: string,
    payload: ClickEventPayload,
    secret: string | null = null,
): Promise<Response> {
    return fetch(collectorUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        },
        body: JSON.stringify(payload),
        redirect: 'manual',
        keepalive: true,
        // An unreachable collector must not hold the worker (or the
        // event loop) for as long as the platform allows.
        signal: AbortSignal.timeout(BEACON_TIMEOUT_MS),
    });
}

/** How long the beacon may take before the click is given up as uncounted. */
export const BEACON_TIMEOUT_MS = 5_000;
