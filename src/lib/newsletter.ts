/**
 * Server side of the newsletter: the sign-up form posts HERE, and the
 * links of the mails open HERE, on a root-level path of this website
 * (`newsletter-paths.ts`). Both are forwarded to the Foundry API with
 * the secret this server shares with it; a browser never talks to
 * Foundry, and a subscriber only ever sees this website's own domain.
 *
 *   GET  /{path}?t={form token}  a timing stamp, asked by the page's script
 *   POST /{path}                 a sign-up; forwarded to
 *                                `{API}/events/newsletter/subscriptions`
 *   GET  /{path}?r=...           "check your inbox", for a visitor without JavaScript
 *   GET  /{path}?k={link}        a link of a mail (confirm, unsubscribe,
 *                                withdraw partner offers) was OPENED. Nothing
 *                                changes: links are opened by mail scanners
 *                                and previews. Foundry is asked what the link
 *                                would do (`{API}/events/newsletter/links`,
 *                                `act: false`) and the page shows ONE button.
 *   POST /{path}?k={link}        with `act=follow`, from this website: the
 *                                button was pressed, Foundry does it
 *                                (`act: true`). What the link does is in its
 *                                signature: Foundry decides.
 *   POST /{path}?k={link}        anything else: the one-click unsubscribe of
 *                                a mail client (RFC 8058): no page, no
 *                                origin, and Foundry lets it do nothing but
 *                                unsubscribe.
 *
 * What the visitor is told:
 *   - the form answers the same thing whether the address is new,
 *     waiting for its confirmation or already subscribed: "check your
 *     inbox". Nobody learns from this form who is subscribed;
 *   - a link is answered on Foundry's explicit word only. Anything
 *     else (an outage, a proxy's page) is "this link did not work",
 *     never "you are unsubscribed".
 *
 * The machinery shared with the contact form is `form-relay.ts`.
 */
import {
    backLink,
    barePage,
    createSenderGate,
    escapeHtml,
    formText,
    forward,
    isForeignOrigin,
    isStored,
    json,
    readForm,
    readReceipt,
    receiptRedirect,
    refusalStatus,
    relaySecret,
    resolveApiUrl,
    safeLocale,
    safeReturnPath,
    seeOther,
    stampResponse,
    statusWord,
    visitorContext,
    visitorFields,
    visitorOf,
    wantsJson,
} from './form-relay.ts';
import { useTranslations } from './i18n/index.ts';
import type { Dictionary } from './i18n/types.ts';
import { matchNewsletterPath } from './newsletter-paths.ts';

export { matchNewsletterPath };

/** Hidden inputs of the form that are not the visitor's words. */
const CONTROL_FIELDS = ['token', 'stamp', 'page', 'locale', 'wording'];

/** An address, a box and the field nobody fills; a little room beside. */
const MAX_FIELDS = 6;

/** The sealed wording is a few hundred characters of text. */
const MAX_WORDING_CHARS = 8_000;

/** The first, in-process limits; Foundry counts again, durably. */
const signups = createSenderGate({ perSender: 5, withoutAddress: 5, perWebsite: 60 });

/**
 * Confirmation links only: opened by mail clients and scanners too,
 * so more room, still bounded. A confirmation refused here can be
 * pressed again later.
 *
 * A link to LEAVE (unsubscribe, withdraw partner offers) is never
 * counted on this side. This server cannot tell a real one from junk
 * (the signature is under a key only Foundry holds), and a budget
 * shared with junk would let junk have a real unsubscription answered
 * 429 and lost. Foundry checks the signature first and keeps a budget
 * for the bad ones alone.
 */
const confirmations = createSenderGate({ perSender: 30, withoutAddress: 120, perWebsite: 600 });

/** Test seam: forget every counted request. */
export function __resetNewsletterRateLimits(): void {
    signups.reset();
    confirmations.reset();
}

/** What Foundry may say a link did. Any other word is "invalid". */
const LINK_SENTENCES = {
    confirmed: 'confirmed',
    unsubscribed: 'unsubscribed',
    partner_withdrawn: 'partnerWithdrawn',
} as const satisfies Record<string, keyof Dictionary['newsletterSignup']>;

type LinkOutcome = keyof typeof LINK_SENTENCES;

function isLinkOutcome(word: string | null): word is LinkOutcome {
    return word !== null && Object.hasOwn(LINK_SENTENCES, word);
}

/** What a link that was only opened would do: the question asked, and its button. */
const LINK_QUESTIONS = {
    c1: { prompt: 'confirmPrompt', button: 'confirmButton' },
    u1: { prompt: 'unsubscribePrompt', button: 'unsubscribeButton' },
    p1: { prompt: 'partnerWithdrawPrompt', button: 'partnerWithdrawButton' },
} as const satisfies Record<string, { prompt: keyof Dictionary['newsletterSignup']; button: keyof Dictionary['newsletterSignup'] }>;

type LinkAction = keyof typeof LINK_QUESTIONS;

/** Value of the hidden field that tells the button of a link's page from a mail client's own POST. */
const BUTTON_FIELD = 'act';
const BUTTON_VALUE = 'follow';

/** A link token is ours when it is shaped like one; whether it is genuine is Foundry's call. */
function linkToken(url: URL): string | null {
    const token = url.searchParams.get('k');
    return token !== null && /^[cup]1\.[A-Za-z0-9._-]{16,400}$/.test(token) ? token : null;
}

function page(args: { locale: string; key: keyof Dictionary['newsletterSignup']; ok: boolean; returnPath: string | null; status: number; before?: string }): Response {
    const t = useTranslations(args.locale);

    return barePage({
        locale: args.locale,
        sentence: t(`newsletterSignup.${args.key}`),
        role: args.ok ? 'status' : 'alert',
        way: (args.before ?? '') + (args.returnPath !== null
            ? backLink(args.returnPath, t('newsletterSignup.back'))
            : `<p>${escapeHtml(t('newsletterSignup.errorBack'))}</p>`),
        status: args.status,
    });
}

interface Reply {
    request: Request;
    returnPath: string;
    locale: string;
}

/** "Not taken": JSON for the page's script, a page of its own otherwise. */
function refuse(reply: Reply, status: number): Response {
    return wantsJson(reply.request) ? json({ ok: false }, status) : page({ locale: reply.locale, key: 'error', ok: false, returnPath: null, status });
}

interface LinkAnswer {
    locale?: unknown;
    page?: unknown;
    action?: unknown;
    partner_offers?: unknown;
    partner_withdrawal_token?: unknown;
}

/** Whether partner offers are part of it, said in a sentence of its own. */
function partnersLine(locale: string, answer: LinkAnswer): string {
    if (typeof answer.partner_offers !== 'boolean') {
        return '';
    }

    return `<p>${escapeHtml(useTranslations(locale)(answer.partner_offers ? 'newsletterSignup.partnersIncluded' : 'newsletterSignup.partnersNotIncluded'))}</p>`;
}

/**
 * The page of a link that was opened and is good: the question, and
 * ONE button that posts back to the same address. Nothing has changed
 * yet, and nothing will unless a person presses it: a mail scanner or
 * a preview that opens the link gets this page and stops there.
 */
function questionPage(url: URL, token: string, locale: string, action: LinkAction, answer: LinkAnswer): Response {
    const t = useTranslations(locale);
    const question = LINK_QUESTIONS[action];
    const target = `${url.pathname}?${new URLSearchParams({ k: token, l: locale }).toString()}`;

    return barePage({
        locale,
        sentence: t(`newsletterSignup.${question.prompt}`),
        role: 'status',
        way: `${action === 'c1' ? partnersLine(locale, answer) : ''}<form method="post" action="${escapeHtml(target)}">`
            + `<input type="hidden" name="${BUTTON_FIELD}" value="${BUTTON_VALUE}">`
            + `<button type="submit">${escapeHtml(t(`newsletterSignup.${question.button}`))}</button></form>`,
        status: 200,
    });
}

/**
 * A link of a mail: opened (`act` false: Foundry changes nothing and
 * says what the link would do), its button pressed (`act` true), or
 * posted to by a mail client by itself (`oneClick`).
 */
async function followLink(args: { request: Request; url: URL; clientAddress?: string | null; token: string | null; act: boolean; oneClick: boolean }): Promise<Response> {
    const { request, url, token, act, oneClick } = args;
    const asked = safeLocale(url.searchParams.get('l'));
    // A mail client reads a status, a person reads a sentence.
    const failed = (status: number): Response => oneClick
        ? new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
        : page({ locale: asked, key: 'invalidLink', ok: false, returnPath: '/', status });

    const secret = relaySecret();
    const apiUrl = resolveApiUrl('events/newsletter/links');
    if (token === null) {
        return failed(oneClick ? 400 : 404);
    }
    if (!apiUrl || !secret) {
        return failed(503);
    }

    const visitor = visitorOf(request, url, args.clientAddress);
    if (token.startsWith('c1.') && !(await confirmations.allow(visitor.ip, visitor.host, secret))) {
        return failed(429);
    }

    const forwarded = await forward(apiUrl, secret, {
        token,
        act,
        one_click: oneClick,
        ...(await visitorContext(request, visitor)),
    });
    const outcome = await statusWord(forwarded);
    const answer: LinkAnswer = outcome === null ? {} : ((await forwarded!.json()) as LinkAnswer | null) ?? {};
    const locale = typeof answer.locale === 'string' ? safeLocale(answer.locale) : asked;

    // Good, and only opened: ask, with a button. Never told to a mail client, never when a button was pressed.
    if (outcome === 'ready' && !act && !oneClick && typeof answer.action === 'string' && Object.hasOwn(LINK_QUESTIONS, answer.action)) {
        return questionPage(url, token, locale, answer.action as LinkAction, answer);
    }
    if (!isLinkOutcome(outcome)) {
        // Foundry said "invalid" (expired, used, altered): 404. It said nothing usable: 502.
        return failed(outcome === 'invalid' ? (oneClick ? 400 : 404) : refusalStatus(forwarded));
    }
    if (oneClick) {
        return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    }

    // After a confirmation: whether partner offers are included, and the way to withdraw them alone.
    const withdrawal = typeof answer.partner_withdrawal_token === 'string' && /^p1\.[A-Za-z0-9._-]{16,400}$/.test(answer.partner_withdrawal_token)
        ? `<p><a href="${escapeHtml(`${url.pathname}?${new URLSearchParams({ k: answer.partner_withdrawal_token, l: locale }).toString()}`)}">${escapeHtml(useTranslations(locale)('newsletterSignup.partnerWithdrawLink'))}</a></p>`
        : '';

    return page({
        locale,
        key: LINK_SENTENCES[outcome],
        ok: true,
        returnPath: safeReturnPath(answer.page),
        status: 200,
        before: outcome === 'confirmed' ? partnersLine(locale, answer) + withdrawal : '',
    });
}

async function handleGet(args: { request: Request; url: URL; clientAddress?: string | null }): Promise<Response> {
    const { url } = args;

    // Opening a link changes nothing, whoever opens it.
    if (url.searchParams.has('k')) {
        return followLink({ ...args, token: linkToken(url), act: false, oneClick: false });
    }
    if (url.searchParams.has('r')) {
        const receipt = await readReceipt(url, relaySecret());

        // An old or altered receipt confirms nothing: back to the page.
        return receipt.valid
            ? page({ locale: receipt.locale, key: 'pending', ok: true, returnPath: receipt.returnPath, status: 200 })
            : seeOther(receipt.returnPath);
    }

    return stampResponse(url.searchParams.get('t'), relaySecret());
}

/**
 * A POST to a link. The button of the link's own page says so in a
 * hidden field, and must come from this website; anything else is a
 * mail client's one-click request, which Foundry lets do nothing but
 * unsubscribe.
 */
async function handleLinkPost(args: { request: Request; url: URL; clientAddress?: string | null }): Promise<Response> {
    const { request, url } = args;
    const form = await readForm(request);
    const pressed = typeof form !== 'number' && formText(form, BUTTON_FIELD) === BUTTON_VALUE;

    if (pressed && isForeignOrigin(request, url)) {
        return page({ locale: safeLocale(url.searchParams.get('l')), key: 'invalidLink', ok: false, returnPath: '/', status: 403 });
    }

    return followLink({ ...args, token: linkToken(url), act: pressed, oneClick: !pressed });
}

export async function handleNewsletterRequest(args: {
    request: Request;
    url: URL;
    clientAddress?: string | null;
}): Promise<Response> {
    const { request, url, clientAddress } = args;

    if (request.method === 'GET') {
        return handleGet(args);
    }
    if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } });
    }
    if (url.searchParams.has('k')) {
        return handleLinkPost(args);
    }

    const unknown: Reply = { request, returnPath: '/', locale: 'en' };
    if (isForeignOrigin(request, url)) {
        return refuse(unknown, 403);
    }

    const form = await readForm(request);
    if (typeof form === 'number') {
        return refuse(unknown, form);
    }

    const reply: Reply = { request, returnPath: safeReturnPath(formText(form, 'page')), locale: safeLocale(formText(form, 'locale')) };

    const secret = relaySecret();
    const apiUrl = resolveApiUrl('events/newsletter/subscriptions');
    if (!apiUrl || !secret) {
        return refuse(reply, 503);
    }

    const visitor = visitorOf(request, url, clientAddress);
    if (!(await signups.allow(visitor.ip, visitor.host, secret))) {
        return refuse(reply, 429);
    }

    const forwarded = await forward(apiUrl, secret, {
        token: formText(form, 'token'),
        stamp: formText(form, 'stamp'),
        // The words the visitor had in front of them, sealed by the API: returned untouched.
        wording: formText(form, 'wording')?.slice(0, MAX_WORDING_CHARS) ?? null,
        locale: formText(form, 'locale')?.slice(0, 12) ?? null,
        page: reply.returnPath,
        ...(await visitorContext(request, visitor)),
        fields: visitorFields(form, CONTROL_FIELDS, MAX_FIELDS),
    });

    if (await isStored(forwarded)) {
        return wantsJson(request)
            ? json({ ok: true }, 200)
            : receiptRedirect(url, reply.locale, reply.returnPath, secret);
    }

    return refuse(reply, refusalStatus(forwarded));
}
