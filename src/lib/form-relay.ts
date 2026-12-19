/**
 * What the server side of every form of a website shares: the contact
 * form (`contact-form.ts`) and the newsletter sign-up
 * (`newsletter.ts`) both receive the visitor's request on a root-level
 * path of this website and forward it to the Foundry API. A browser
 * never talks to Foundry.
 *
 * Kept here, once:
 *   - where Foundry is and how it is authenticated (the one secret
 *     this server shares with it, sent over https only);
 *   - the timing stamp a static page cannot carry, and the short-lived
 *     receipt that lets a visitor without JavaScript see a
 *     confirmation page;
 *   - who the sender is (an address the visitor does not write) and
 *     the first, in-process rate limits;
 *   - reading a posted form without ever holding more than a few
 *     kilobytes;
 *   - the bare page shown when no theme is resolved.
 *
 * What the visitor is told is decided by each form, on Foundry's
 * EXPLICIT answer only: a bare 2xx from a proxy or a login page is
 * never a confirmation.
 */
import { getVisitorCountry } from './affiliate.ts';
import { trustedClientAddress } from './client-address.ts';
import { eventsUrl, type EventsEndpoint } from './events-url.ts';
import { lookupCountry } from './geoip.ts';
import { normaliseHost } from './host.ts';

/** A form of ours is a few kilobytes; nothing beyond this is read. */
const MAX_BODY_BYTES = 64 * 1024;

/** Seconds a receipt opens the confirmation page of its submission. */
const RECEIPT_MAX_AGE_SECONDS = 600;

export const MAX_FIELD_CHARS = 25_000;
const FORWARD_TIMEOUT_MS = 8_000;
const HOUR_MS = 3_600_000;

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

export interface SenderLimits {
    /** Submissions a sender may post per hour, before Foundry is asked. */
    perSender: number;
    /**
     * Submissions per hour, for ALL the visitors of a website together,
     * when the deployment names no trustworthy address for them
     * (`lib/client-address.ts`): strict, because it is the only limit left.
     */
    withoutAddress: number;
    /** Submissions a website accepts per hour, whoever writes. */
    perWebsite: number;
}

export interface SenderGate {
    /** Count one submission; false once the sender or the website is over its limit. */
    allow(ip: string | null, host: string, secret: string): Promise<boolean>;
    /** Test seam: forget every counted submission. */
    reset(): void;
}

/** The in-process limits of one form. Each form counts on its own. */
export function createSenderGate(limits: SenderLimits): SenderGate {
    let sender = createRateLimiter(limits.perSender);
    let anonymous = createRateLimiter(limits.withoutAddress);
    let website = createRateLimiter(limits.perWebsite);

    return {
        async allow(ip: string | null, host: string, secret: string): Promise<boolean> {
            const withinSenderLimit = ip === null
                ? anonymous.hit(host)
                // Counted on a hash: this process holds no visitor address.
                : sender.hit(await sha256Hex(`${ip}|${new Date().toISOString().slice(0, 10)}|${secret}`));

            return withinSenderLimit && website.hit(host);
        },
        reset(): void {
            sender = createRateLimiter(limits.perSender);
            anonymous = createRateLimiter(limits.withoutAddress);
            website = createRateLimiter(limits.perWebsite);
        },
    };
}

/** Trimmed, like the API trims its own copy: a stray newline in a secret store must not split the two. */
export function relayEnv(name: 'FOUNDRY_CONTACT_SECRET' | 'WEBSITE_BUILD_HOSTNAME'): string | null {
    const value = import.meta.env?.[name]
        ?? (typeof process !== 'undefined' ? process.env[name] : undefined);
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** The secret this server shares with Foundry, whatever the form. */
export function relaySecret(): string | null {
    return relayEnv('FOUNDRY_CONTACT_SECRET');
}

/**
 * An endpoint of the receiving end (`lib/events-url.ts`), the same
 * base as the click collector. Unlike a click, these requests carry
 * the deployment's secret and what a visitor typed: they are sent over https
 * only. Plain http is accepted for a loopback host alone (a
 * developer's own machine), where nothing leaves it. Any other URL
 * counts as no receiving end at all.
 */
export function resolveEventsUrl(endpoint: EventsEndpoint): string | null {
    const raw = eventsUrl(endpoint);
    if (!raw) {
        return null;
    }

    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }

    const isLoopback = /^(localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
        return null;
    }

    return url.toString();
}

export async function sha256Hex(text: string): Promise<string> {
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
 * `FormTokens::consumeStamp` checks. Null when the token is not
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

/** The answer to `GET /{path}?t={form token}`: a stamp, asked by the page's script. */
export async function stampResponse(formToken: string | null, secret: string | null): Promise<Response> {
    const stamp = secret ? await issueStamp(formToken, secret) : null;
    return stamp ? json({ stamp }, 200) : json({ stamp: null }, secret ? 400 : 503);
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

export function safeLocale(raw: unknown): string {
    return typeof raw === 'string' && /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/.test(raw) ? raw : 'en';
}

/**
 * The receipt of one stored submission: what lets the confirmation
 * page be shown, to the visitor who was just redirected and for a few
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

/**
 * The 303 that takes a visitor without JavaScript to the confirmation
 * page of the submission Foundry just stored (so a reload does not
 * resend), and the check of what it carries when that page is asked.
 */
export async function receiptRedirect(url: URL, locale: string, returnPath: string, secret: string): Promise<Response> {
    const query = new URLSearchParams({
        r: await issueReceipt(locale, returnPath, secret),
        l: locale,
        p: returnPath,
    });

    return seeOther(`${url.pathname}?${query.toString()}`);
}

/** The locale and page of a receipt URL, with whether the receipt holds. */
export async function readReceipt(url: URL, secret: string | null): Promise<{ valid: boolean; locale: string; returnPath: string }> {
    const locale = safeLocale(url.searchParams.get('l'));
    const returnPath = safeReturnPath(url.searchParams.get('p'));
    const valid = secret !== null && await isReceiptValid(url.searchParams.get('r'), locale, returnPath, secret);

    return { valid, locale, returnPath };
}

export function seeOther(location: string): Response {
    return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

export function wantsJson(request: Request): boolean {
    return (request.headers.get('accept') ?? '').includes('application/json');
}

export function json(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The page a visitor lands on outside any page of the website: one
 * sentence and a way back. Deliberately bare: it is rendered before
 * any tenant is resolved, so it has no theme, and it is never indexed
 * nor cached.
 *
 * @param args.way  what follows the sentence, already HTML
 */
export function barePage(args: { locale: string; sentence: string; role: 'status' | 'alert'; way: string; status: number }): Response {
    const html = `<!doctype html>
<html lang="${escapeHtml(args.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(args.sentence)}</title>
<style>body{font:1rem/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1.25rem;color:#1a1a1a}</style>
</head>
<body>
<main>
<p role="${args.role}">${escapeHtml(args.sentence)}</p>
${args.way}
</main>
</body>
</html>`;

    return new Response(html, {
        status: args.status,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    });
}

/** A link back to a page of this website, for under a bare page's sentence. */
export function backLink(returnPath: string, label: string): string {
    return `<p><a href="${escapeHtml(returnPath)}">${escapeHtml(label)}</a></p>`;
}

/**
 * A form post must come from a page of this very host. Browsers send
 * `Origin` on every cross-origin POST; one that names another host is
 * another website posting into this form.
 */
export function isForeignOrigin(request: Request, url: URL): boolean {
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

/**
 * The posted form, read within the size limit.
 *
 * @returns the fields, or the HTTP status the request is refused with
 */
export async function readForm(request: Request): Promise<FormData | number> {
    const contentType = request.headers.get('content-type') ?? '';
    if (!isFormContentType(contentType)) {
        return 415;
    }
    const body = await readBodyCapped(request);
    if (typeof body === 'number') {
        return body;
    }

    try {
        return await new Response(new Blob([body as BlobPart]), { headers: { 'content-type': contentType } }).formData();
    } catch {
        return 400;
    }
}

/** A text field of a posted form, clipped; null when absent or empty. */
export function formText(form: FormData, name: string): string | null {
    const value = form.get(name);
    return typeof value === 'string' && value !== '' ? value.slice(0, MAX_FIELD_CHARS) : null;
}

/**
 * Every field of the form that is the visitor's own, as typed: which
 * one is the honeypot is Foundry's knowledge, not this server's.
 */
export function visitorFields(form: FormData, controlFields: readonly string[], maxFields: number): Record<string, string> {
    const fields: Record<string, string> = {};
    for (const [name, value] of form.entries()) {
        if (typeof value !== 'string' || controlFields.includes(name)) continue;
        if (Object.keys(fields).length >= maxFields) break;
        fields[name] = value.slice(0, MAX_FIELD_CHARS);
    }
    return fields;
}

export interface Visitor {
    /** The address the deployment's edge vouches for, or none: never one the visitor wrote. */
    ip: string | null;
    /** The website's host, `unknown` when nothing names it. */
    host: string;
}

export function visitorOf(request: Request, url: URL, clientAddress?: string | null): Visitor {
    return {
        ip: trustedClientAddress(request.headers, clientAddress),
        host: normaliseHost(url.hostname) ?? relayEnv('WEBSITE_BUILD_HOSTNAME') ?? 'unknown',
    };
}

/** What Foundry is told about the request, beside what the form says. */
export async function visitorContext(request: Request, visitor: Visitor): Promise<{ host: string | null; country: string | null; user_agent: string | null; ip: string | null }> {
    return {
        host: visitor.host === 'unknown' ? null : visitor.host,
        country: getVisitorCountry(request.headers) ?? await lookupCountry(visitor.ip),
        user_agent: request.headers.get('user-agent')?.slice(0, 512) ?? null,
        ip: visitor.ip,
    };
}

/**
 * Post to Foundry with the shared secret, and wait for its answer.
 * Null when it is unreachable or too slow: nothing is then known to be
 * stored. A redirect is never followed, so the secret is never replayed
 * elsewhere: the 3xx comes back as it is and reads as "not stored"
 * (only a 200 with the explicit word confirms). `manual` and not
 * `error`: the Workers runtime knows `follow` and `manual` only, and
 * throws on `error` before anything is sent.
 */
export async function forward(apiUrl: string, secret: string, body: unknown): Promise<Response | null> {
    try {
        return await fetch(apiUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                Authorization: `Bearer ${secret}`,
            },
            body: JSON.stringify(body),
            redirect: 'manual',
            signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
        });
    } catch {
        return null;
    }
}

/** The `status` word of Foundry's JSON answer to a 200, null for anything else. */
export async function statusWord(response: Response | null): Promise<string | null> {
    if (response === null || response.status !== 200) {
        return null;
    }
    try {
        const body = (await response.clone().json()) as { status?: unknown } | null;
        return body !== null && typeof body === 'object' && typeof body.status === 'string' ? body.status : null;
    } catch {
        return null;
    }
}

/**
 * Foundry's explicit word that it stored this submission: HTTP 200 and
 * `{"status": "stored"}`. Any other 2xx (an empty body, a proxy's
 * page, a redirect followed to a login form) is not a confirmation.
 */
export async function isStored(response: Response | null): Promise<boolean> {
    return (await statusWord(response)) === 'stored';
}

/**
 * The status a refusal is answered with: 422 and 429 are the visitor's
 * to hear about as such; anything else is this deployment's fault
 * (secret, configuration, outage).
 */
export function refusalStatus(response: Response | null): number {
    return response !== null && (response.status === 422 || response.status === 429) ? response.status : 502;
}
