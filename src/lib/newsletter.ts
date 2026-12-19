/**
 * Server side of the newsletter: a sign-up read by `forms/gateway.ts`
 * is forwarded from here, and the links of the mails open here, on a
 * root-level path of this website (`newsletter-paths.ts`). Both go to
 * the Foundry API with the secret this server shares with it; a
 * browser never talks to Foundry, and a subscriber only ever sees this
 * website's own domain.
 *
 *   a sign-up                    forwarded to
 *                                `{API}/events/newsletter/subscriptions`
 *   GET  /{path}?k={link}        a link of a mail (confirm, unsubscribe,
 *                                withdraw partner offers) was OPENED. Nothing
 *                                changes: links are opened by mail scanners
 *                                and previews. Foundry is asked what the link
 *                                would do (`{API}/events/newsletter/links`,
 *                                `act: false`) and the page shows ONE button.
 *   POST /{path}?k={link}        with the theme's button field, from this
 *                                website: the button was pressed, Foundry does
 *                                it (`act: true`). What the link does is in its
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
 * The machinery shared with the contact form is `form-relay.ts`; the
 * pages are written by the dialect of the website's theme.
 */
import {
    backLink,
    createSenderGate,
    escapeHtml,
    formText,
    forward,
    isForeignOrigin,
    isStored,
    readForm,
    refusalStatus,
    relaySecret,
    resolveEventsUrl,
    safeLocale,
    safeReturnPath,
    statusWord,
    visitorContext,
    visitorOf,
    htmlPage,
    type FormRequest,
} from './form-relay.ts';
import type { FormDialect, Submission } from './forms/dialect.ts';
import { useTranslations } from './i18n/index.ts';
import type { Dictionary } from './i18n/types.ts';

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

/** A link token is ours when it is shaped like one; whether it is genuine is Foundry's call. */
function linkToken(url: URL): string | null {
    const token = url.searchParams.get('k');
    return token !== null && /^[cup]1\.[A-Za-z0-9._-]{16,400}$/.test(token) ? token : null;
}

interface LinkRequest extends FormRequest {
    dialect: FormDialect;
}

/** A page of the website's theme saying one sentence of the newsletter. */
function page(dialect: FormDialect, args: { locale: string; key: keyof Dictionary['newsletterSignup']; ok: boolean; status: number; extra: string }): Response {
    return htmlPage(dialect.page({
        ok: args.ok,
        sentence: useTranslations(args.locale)(`newsletterSignup.${args.key}`),
        status: args.status,
        locale: args.locale,
        extra: args.extra,
    }), args.status);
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
function questionPage(dialect: FormDialect, url: URL, token: string, locale: string, action: LinkAction, answer: LinkAnswer): Response {
    const t = useTranslations(locale);
    const question = LINK_QUESTIONS[action];
    const target = `${url.pathname}?${new URLSearchParams({ k: token, l: locale }).toString()}`;

    return page(dialect, {
        locale,
        key: question.prompt,
        ok: true,
        status: 200,
        extra: `${action === 'c1' ? partnersLine(locale, answer) : ''}<form method="post" action="${escapeHtml(target)}">`
            + `${dialect.linkButton.html(escapeHtml(t(`newsletterSignup.${question.button}`)))}</form>`,
    });
}

/**
 * A link of a mail: opened (`act` false: Foundry changes nothing and
 * says what the link would do), its button pressed (`act` true), or
 * posted to by a mail client by itself (`oneClick`).
 */
async function followLink(args: LinkRequest & { token: string | null; act: boolean; oneClick: boolean }): Promise<Response> {
    const { request, url, dialect, token, act, oneClick } = args;
    const asked = safeLocale(url.searchParams.get('l'));
    // A mail client reads a status, a person reads a sentence.
    const failed = (status: number): Response => oneClick
        ? new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
        : invalidLink(dialect, asked, status);

    const secret = relaySecret();
    const apiUrl = resolveEventsUrl('newsletter/links');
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
        return questionPage(dialect, url, token, locale, answer.action as LinkAction, answer);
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

    return page(dialect, {
        locale,
        key: LINK_SENTENCES[outcome],
        ok: true,
        status: 200,
        extra: (outcome === 'confirmed' ? partnersLine(locale, answer) + withdrawal : '')
            + backLink(safeReturnPath(answer.page), useTranslations(locale)('newsletterSignup.back')),
    });
}

function invalidLink(dialect: FormDialect, locale: string, status: number): Response {
    return page(dialect, {
        locale,
        key: 'invalidLink',
        ok: false,
        status,
        extra: backLink('/', useTranslations(locale)('newsletterSignup.back')),
    });
}

/**
 * A POST to a link. The button of the link's own page says so in a
 * hidden field, and must come from this website; anything else is a
 * mail client's one-click request, which Foundry lets do nothing but
 * unsubscribe.
 */
async function handleLinkPost(args: LinkRequest): Promise<Response> {
    const { request, url, dialect } = args;
    const form = await readForm(request);
    const pressed = typeof form !== 'number' && formText(form, dialect.linkButton.name) === dialect.linkButton.value;

    if (pressed && isForeignOrigin(request, url)) {
        return invalidLink(dialect, safeLocale(url.searchParams.get('l')), 403);
    }

    return followLink({ ...args, token: linkToken(url), act: pressed, oneClick: !pressed });
}

/** A request to a link of a mail (`?k=`), by GET or POST. */
export async function handleNewsletterLink(args: LinkRequest): Promise<Response> {
    if (args.request.method === 'POST') {
        return handleLinkPost(args);
    }

    // Opening a link changes nothing, whoever opens it.
    return followLink({ ...args, token: linkToken(args.url), act: false, oneClick: false });
}

/**
 * Forward one sign-up to Foundry.
 *
 * @returns 200 when Foundry said it took it, the status of the refusal otherwise
 */
export async function relaySignup(submission: Submission, { request, url, clientAddress }: FormRequest): Promise<number> {
    const secret = relaySecret();
    const apiUrl = resolveEventsUrl('newsletter/subscriptions');
    if (!apiUrl || !secret) {
        return 503;
    }

    const visitor = visitorOf(request, url, clientAddress);
    if (!(await signups.allow(visitor.ip, visitor.host, secret))) {
        return 429;
    }

    const forwarded = await forward(apiUrl, secret, {
        token: submission.token,
        stamp: submission.stamp,
        // The words the visitor had in front of them, sealed by the API: returned untouched.
        wording: submission.wording,
        locale: submission.locale,
        page: submission.page,
        ...(await visitorContext(request, visitor)),
        fields: submission.fields,
    });

    return (await isStored(forwarded)) ? 200 : refusalStatus(forwarded);
}
