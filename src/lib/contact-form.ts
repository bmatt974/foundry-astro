/**
 * Server side of the contact form. Dispatched from `src/middleware.ts`
 * when the URL is one of the root-level paths of `contact-paths.ts`,
 * exactly like the affiliate redirect: the website's own code receives
 * the visitor's request and forwards it to the Foundry API. A browser
 * never talks to Foundry, and no page carries an address.
 *
 *   GET  /{path}?t={form token}   a timing stamp, asked by the page's
 *                                 script when the visitor first touches
 *                                 the form.
 *   POST /{path}                  the form.
 *   GET  /{path}?r={receipt}      the confirmation page of one message
 *                                 (visitors without JavaScript).
 *
 * Why two tokens. Pages are static: the token printed in the page is
 * as old as the build and the same for every visitor, so it proves
 * where the form comes from and nothing about this visitor. The stamp
 * is what dates the typing and makes a submission single-use; it is
 * signed here, with the secret this server shares with Foundry, and
 * checked there. A visitor without JavaScript has no stamp: the
 * message goes through and Foundry weighs the absence.
 *
 * What the visitor is told, decided explicitly: "sent" ONLY when
 * Foundry answered that it stored THIS message (HTTP 200 with
 * `{"status": "stored"}`; a bare 2xx from a proxy or a login page is
 * not that). Refused, rate limited, unreachable, timed out, not
 * configured: all end on the same "not sent", which never says why.
 * Unlike the click beacon, this request is awaited.
 *
 * How it is told:
 *   - with JavaScript the page posts by `fetch` and asks for JSON:
 *     `{ok: true}` or `{ok: false}`. The page shows the outcome in
 *     place and, on a failure, the visitor's text is still there;
 *   - without, a stored message redirects (303, so a reload does not
 *     resend) to a confirmation page this handler renders for a signed,
 *     short-lived receipt of that message. No address of the website
 *     says "sent" on its own: a link or a bookmark cannot show it. A
 *     failure is answered directly with a page that says so; the
 *     browser's back button returns to the form with its text.
 *
 * A message Foundry classifies as spam is answered like any other, so
 * it is confirmed like any other.
 */
import { getVisitorCountry } from './affiliate.ts';
import { trustedClientAddress } from './client-address.ts';
import { matchContactPath } from './contact-paths.ts';
import { lookupCountry } from './geoip.ts';
import { normaliseHost } from './host.ts';
import { useTranslations } from './i18n/index.ts';

export { matchContactPath };

/** Hidden inputs of the form that are not the visitor's words. */
const CONTROL_FIELDS = ['token', 'stamp', 'page', 'locale'];

/** A form of ours is a few kilobytes; nothing beyond this is read. */
const MAX_BODY_BYTES = 64 * 1024;

/** Seconds a receipt opens the confirmation page of its message. */
const RECEIPT_MAX_AGE_SECONDS = 600;
const MAX_FIELDS = 16;
const MAX_FIELD_CHARS = 25_000;
const FORWARD_TIMEOUT_MS = 8_000;
const HOUR_MS = 3_600_000;

/** Submissions a sender may post per hour, before Foundry is asked. */
const MAX_PER_SENDER = 5;

/**
 * Submissions per hour, for ALL the visitors of a website together,
 * when the deployment names no trustworthy address for them
 * (`lib/client-address.ts`): strict, because it is the only limit left.
 */
const MAX_WITHOUT_ADDRESS = 5;

/** Submissions a website accepts per hour, whoever writes. */
const MAX_PER_WEBSITE = 60;

export interface RateLimiter {
    /** Count one attempt; false once the key is over its limit. */
    hit(key: string, now?: number): boolean;
}

/**
 * Fixed-window counter held in this process. `hit` counts the attempt
 * and answers in one synchronous step: there is no moment between
 * "is there room?" and "take it" for a second request to slip into.
 * It is a first, cheap barrier: a worker that restarts or runs in several isolates forgets,
 * which is why Foundry counts again, durably, on its side.
 */
export function createRateLimiter(max: number, windowMs: number = HOUR_MS): RateLimiter {
    const windows = new Map<string, { count: number; resetAt: number }>();

    return {
        hit(key: string, now: number = Date.now()): boolean {
            const current = windows.get(key);
            if (!current || current.resetAt <= now) {
                // Forget what expired, so the map cannot grow for ever.
                for (const [other, entry] of windows) {
                    if (entry.resetAt <= now) windows.delete(other);
                }
                windows.set(key, { count: 1, resetAt: now + windowMs });
                return true;
            }
            current.count += 1;
            return current.count <= max;
        },
    };
}

let senderLimiter = createRateLimiter(MAX_PER_SENDER);
let anonymousLimiter = createRateLimiter(MAX_WITHOUT_ADDRESS);
let websiteLimiter = createRateLimiter(MAX_PER_WEBSITE);

/** Test seam: forget every counted submission. */
export function __resetContactRateLimits(): void {
    senderLimiter = createRateLimiter(MAX_PER_SENDER);
    anonymousLimiter = createRateLimiter(MAX_WITHOUT_ADDRESS);
    websiteLimiter = createRateLimiter(MAX_PER_WEBSITE);
}

/** Trimmed, like the API trims its own copy: a stray newline in a secret store must not split the two. */
function env(name: 'FOUNDRY_API_URL' | 'FOUNDRY_CONTACT_SECRET' | 'WEBSITE_BUILD_HOSTNAME'): string | null {
    const value = import.meta.env?.[name]
        ?? (typeof process !== 'undefined' ? process.env[name] : undefined);
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Same base URL as the click collector: `FOUNDRY_API_URL`. Unlike a
 * click, this request carries the shared secret and a visitor's
 * message: it is sent over https only. Plain http is accepted for a
 * loopback host alone (a developer's own machine), where nothing
 * leaves it. Any other URL counts as no collector at all.
 */
export function resolveCollectorUrl(): string | null {
    const apiBase = env('FOUNDRY_API_URL');
    if (!apiBase) {
        return null;
    }

    let url: URL;
    try {
        url = new URL(`${apiBase.replace(/\/+$/, '')}/events/contact-messages`);
    } catch {
        return null;
    }

    const isLoopback = /^(localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
        return null;
    }

    return url.toString();
}

async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return hex(new Uint8Array(digest));
}

async function hmacHex(payload: string, secret: string): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    return hex(new Uint8Array(signature));
}

function hex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Sign a timing stamp for the website a form token names:
 * `s1.{website}.{issued}.{nonce}.{signature}`, the shape
 * `ContactFormTokens::consumeStamp` checks. Null when the token is not
 * shaped like one of ours; whether it is genuine is Foundry's call.
 */
export async function issueStamp(formToken: string | null, secret: string, now: number = Date.now()): Promise<string | null> {
    const match = /^f1\.(\d{1,18})\.\d{1,12}\.[a-f0-9]{64}$/.exec(formToken ?? '');
    if (!match) {
        return null;
    }
    const nonce = hex(crypto.getRandomValues(new Uint8Array(12)));
    const payload = `s1.${match[1]}.${Math.floor(now / 1000)}.${nonce}`;

    return `${payload}.${await hmacHex(payload, secret)}`;
}

/**
 * Where the visitor goes back to: the page the form says it is on,
 * kept only when it is a plain path of this origin. Anything else (an
 * absolute URL, `//host`, a backslash) falls back to the root, so the
 * form can never be used to bounce a visitor to another website.
 */
export function safeReturnPath(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length > 2048) {
        return '/';
    }
    return /^\/(?!\/)[A-Za-z0-9\-._~%\/]*$/.test(raw) ? raw : '/';
}

/**
 * The receipt of one stored message: what lets the confirmation page
 * be shown, to the visitor who was just redirected and for a few
 * minutes only. It signs the locale and the page it carries, so the
 * confirmation cannot be rewritten into a link elsewhere.
 */
export async function issueReceipt(locale: string, page: string, secret: string, now: number = Date.now()): Promise<string> {
    const payload = `r1.${Math.floor(now / 1000)}.${hex(crypto.getRandomValues(new Uint8Array(8)))}`;

    return `${payload}.${await hmacHex(`${payload}|${locale}|${page}`, secret)}`;
}

export async function isReceiptValid(receipt: string | null, locale: string, page: string, secret: string, now: number = Date.now()): Promise<boolean> {
    const match = /^(r1\.(\d{1,12})\.[a-f0-9]{16})\.([a-f0-9]{64})$/.exec(receipt ?? '');
    if (!match) {
        return false;
    }
    const age = Math.floor(now / 1000) - Number(match[2]);
    if (age < 0 || age > RECEIPT_MAX_AGE_SECONDS) {
        return false;
    }

    return timingSafeEqual(match[3], await hmacHex(`${match[1]}|${locale}|${page}`, secret));
}

function timingSafeEqual(left: string, right: string): boolean {
    if (left.length !== right.length) {
        return false;
    }
    let difference = 0;
    for (let index = 0; index < left.length; index++) {
        difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
    }
    return difference === 0;
}

function wantsJson(request: Request): boolean {
    return (request.headers.get('accept') ?? '').includes('application/json');
}

function json(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function safeLocale(raw: unknown): string {
    return typeof raw === 'string' && /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/.test(raw) ? raw : 'en';
}

/**
 * The page a visitor without JavaScript lands on: one sentence and a
 * way back. Deliberately bare: it is rendered before any tenant is
 * resolved, so it has no theme, and it is never indexed nor cached.
 */
function statusPage(args: { sent: boolean; locale: string; returnPath: string; status: number }): Response {
    const t = useTranslations(args.locale);
    const sentence = t(args.sent ? 'contactForm.sent' : 'contactForm.error');
    const way = args.sent
        ? `<p><a href="${escapeHtml(args.returnPath)}">${escapeHtml(t('contactForm.sentBack'))}</a></p>`
        : `<p>${escapeHtml(t('contactForm.errorBack'))}</p>`;

    const html = `<!doctype html>
<html lang="${escapeHtml(args.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(sentence)}</title>
<style>body{font:1rem/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1.25rem;color:#1a1a1a}</style>
</head>
<body>
<main>
<p role="${args.sent ? 'status' : 'alert'}">${escapeHtml(sentence)}</p>
${way}
</main>
</body>
</html>`;

    return new Response(html, {
        status: args.status,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    });
}

interface Reply {
    request: Request;
    returnPath: string;
    locale: string;
}

/** "Not sent": JSON for the page's script, a page of its own otherwise. */
function refuse(reply: Reply, status: number): Response {
    return wantsJson(reply.request)
        ? json({ ok: false }, status)
        : statusPage({ sent: false, locale: reply.locale, returnPath: reply.returnPath, status });
}

/** "Sent", for the one message Foundry just stored. */
async function confirm(reply: Reply, url: URL, secret: string): Promise<Response> {
    if (wantsJson(reply.request)) {
        return json({ ok: true }, 200);
    }

    const query = new URLSearchParams({
        r: await issueReceipt(reply.locale, reply.returnPath, secret),
        l: reply.locale,
        p: reply.returnPath,
    });

    return new Response(null, {
        status: 303,
        headers: { Location: `${url.pathname}?${query.toString()}`, 'Cache-Control': 'no-store' },
    });
}

/**
 * A form post must come from a page of this very host. Browsers send
 * `Origin` on every cross-origin POST; one that names another host is
 * another website posting into this form.
 */
function isForeignOrigin(request: Request, url: URL): boolean {
    const origin = request.headers.get('origin');
    if (!origin) {
        return false;
    }
    try {
        return new URL(origin).host !== url.host;
    } catch {
        return true;
    }
}

/**
 * Read the body up to `MAX_BODY_BYTES` and stop: `Content-Length` is
 * the sender's word (and a chunked body has none), so the bytes are
 * counted as they arrive and the stream is cancelled at the limit.
 * Nothing larger is ever held in memory.
 *
 * @returns the bytes, or the HTTP status the request is refused with
 */
export async function readBodyCapped(request: Request, maxBytes: number = MAX_BODY_BYTES): Promise<Uint8Array | number> {
    const declared = request.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
        return 413;
    }
    if (request.body === null) {
        return 400;
    }

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            received += value.byteLength;
            if (received > maxBytes) {
                await reader.cancel().catch(() => undefined);
                return 413;
            }
            chunks.push(value);
        }
    } catch {
        return 400;
    }

    const body = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return body;
}

/** Only what an HTML form or `fetch(URLSearchParams)` sends: refused before a byte is read. */
function isFormContentType(contentType: string): boolean {
    const type = contentType.split(';')[0].trim().toLowerCase();
    return type === 'application/x-www-form-urlencoded' || type === 'multipart/form-data';
}

async function handleGet(url: URL, secret: string | null): Promise<Response> {
    if (url.searchParams.has('r')) {
        const locale = safeLocale(url.searchParams.get('l'));
        const returnPath = safeReturnPath(url.searchParams.get('p'));
        const valid = secret !== null && await isReceiptValid(url.searchParams.get('r'), locale, returnPath, secret);

        // An old or altered receipt confirms nothing: back to the page.
        return valid
            ? statusPage({ sent: true, locale, returnPath, status: 200 })
            : new Response(null, { status: 303, headers: { Location: returnPath, 'Cache-Control': 'no-store' } });
    }

    const stamp = secret ? await issueStamp(url.searchParams.get('t'), secret) : null;
    return stamp ? json({ stamp }, 200) : json({ stamp: null }, secret ? 400 : 503);
}

export async function handleContactRequest(args: {
    request: Request;
    url: URL;
    clientAddress?: string | null;
}): Promise<Response> {
    const { request, url, clientAddress } = args;
    const secret = env('FOUNDRY_CONTACT_SECRET');

    if (request.method === 'GET') {
        return handleGet(url, secret);
    }
    if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } });
    }

    const unknown: Reply = { request, returnPath: '/', locale: 'en' };
    if (isForeignOrigin(request, url)) {
        return refuse(unknown, 403);
    }

    const contentType = request.headers.get('content-type') ?? '';
    if (!isFormContentType(contentType)) {
        return refuse(unknown, 415);
    }
    const body = await readBodyCapped(request);
    if (typeof body === 'number') {
        return refuse(unknown, body);
    }

    let form: FormData;
    try {
        form = await new Response(new Blob([body as BlobPart]), { headers: { 'content-type': contentType } }).formData();
    } catch {
        return refuse(unknown, 400);
    }

    const text = (name: string): string | null => {
        const value = form.get(name);
        return typeof value === 'string' && value !== '' ? value.slice(0, MAX_FIELD_CHARS) : null;
    };
    const reply: Reply = { request, returnPath: safeReturnPath(text('page')), locale: safeLocale(text('locale')) };

    const collectorUrl = resolveCollectorUrl();
    if (!collectorUrl || !secret) {
        return refuse(reply, 503);
    }

    // The address the deployment's edge vouches for, or none: never one
    // the visitor wrote (see lib/client-address.ts).
    const ip = trustedClientAddress(request.headers, clientAddress);
    const host = normaliseHost(url.hostname) ?? env('WEBSITE_BUILD_HOSTNAME') ?? 'unknown';
    const withinSenderLimit = ip === null
        ? anonymousLimiter.hit(host)
        // Counted on a hash: this process holds no visitor address.
        : senderLimiter.hit(await sha256Hex(`${ip}|${new Date().toISOString().slice(0, 10)}|${secret}`));
    if (!withinSenderLimit || !websiteLimiter.hit(host)) {
        return refuse(reply, 429);
    }

    // Every other field goes as typed: which one is the honeypot is
    // Foundry's knowledge, not this file's.
    const fields: Record<string, string> = {};
    for (const [name, value] of form.entries()) {
        if (typeof value !== 'string' || CONTROL_FIELDS.includes(name)) continue;
        if (Object.keys(fields).length >= MAX_FIELDS) break;
        fields[name] = value.slice(0, MAX_FIELD_CHARS);
    }

    const country = getVisitorCountry(request.headers) ?? await lookupCountry(ip);

    let forwarded: Response;
    try {
        forwarded = await fetch(collectorUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                Authorization: `Bearer ${secret}`,
            },
            body: JSON.stringify({
                token: text('token'),
                stamp: text('stamp'),
                host: host === 'unknown' ? null : host,
                locale: text('locale')?.slice(0, 12) ?? null,
                page: reply.returnPath,
                country,
                user_agent: request.headers.get('user-agent')?.slice(0, 512) ?? null,
                ip,
                fields,
            }),
            redirect: 'error',
            signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
        });
    } catch {
        // Unreachable or too slow: the message is not known to be stored.
        return refuse(reply, 502);
    }

    if (await isStored(forwarded)) {
        return confirm(reply, url, secret);
    }

    // 422 and 429 are the visitor's to hear about as such; anything
    // else is this deployment's fault (secret, configuration, outage).
    return refuse(reply, forwarded.status === 422 || forwarded.status === 429 ? forwarded.status : 502);
}

/**
 * Foundry's explicit word that it stored this message: HTTP 200 and
 * `{"status": "stored"}`. Any other 2xx (an empty body, a proxy's
 * page, a redirect followed to a login form) is not a confirmation.
 */
async function isStored(response: Response): Promise<boolean> {
    if (response.status !== 200) {
        return false;
    }
    try {
        const body = (await response.json()) as { status?: unknown } | null;
        return body !== null && typeof body === 'object' && body.status === 'stored';
    } catch {
        return false;
    }
}
