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
import { matchContactPath } from './contact-paths.ts';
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
    visitorContext,
    visitorFields,
    visitorOf,
    wantsJson,
} from './form-relay.ts';
import { useTranslations } from './i18n/index.ts';

export { matchContactPath };
// The machinery every form shares lives in `form-relay.ts`.
export { createRateLimiter, isReceiptValid, issueReceipt, issueStamp, readBodyCapped, safeReturnPath } from './form-relay.ts';
export type { RateLimiter } from './form-relay.ts';

/** Hidden inputs of the form that are not the visitor's words. */
const CONTROL_FIELDS = ['token', 'stamp', 'page', 'locale'];

const MAX_FIELDS = 16;

/** The first, in-process limits; Foundry counts again, durably. */
const senders = createSenderGate({ perSender: 5, withoutAddress: 5, perWebsite: 60 });

/** Test seam: forget every counted submission. */
export function __resetContactRateLimits(): void {
    senders.reset();
}

/** Where a contact message is forwarded, null when no usable API is configured. */
export function resolveCollectorUrl(): string | null {
    return resolveApiUrl('events/contact-messages');
}

/** The page a visitor without JavaScript lands on: "sent" or "not sent". */
function statusPage(args: { sent: boolean; locale: string; returnPath: string; status: number }): Response {
    const t = useTranslations(args.locale);

    return barePage({
        locale: args.locale,
        sentence: t(args.sent ? 'contactForm.sent' : 'contactForm.error'),
        role: args.sent ? 'status' : 'alert',
        way: args.sent
            ? backLink(args.returnPath, t('contactForm.sentBack'))
            : `<p>${escapeHtml(t('contactForm.errorBack'))}</p>`,
        status: args.status,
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

async function handleGet(url: URL, secret: string | null): Promise<Response> {
    if (url.searchParams.has('r')) {
        const receipt = await readReceipt(url, secret);

        // An old or altered receipt confirms nothing: back to the page.
        return receipt.valid
            ? statusPage({ sent: true, locale: receipt.locale, returnPath: receipt.returnPath, status: 200 })
            : seeOther(receipt.returnPath);
    }

    return stampResponse(url.searchParams.get('t'), secret);
}

export async function handleContactRequest(args: {
    request: Request;
    url: URL;
    clientAddress?: string | null;
}): Promise<Response> {
    const { request, url, clientAddress } = args;
    const secret = relaySecret();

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

    const form = await readForm(request);
    if (typeof form === 'number') {
        return refuse(unknown, form);
    }

    const reply: Reply = { request, returnPath: safeReturnPath(formText(form, 'page')), locale: safeLocale(formText(form, 'locale')) };

    const collectorUrl = resolveCollectorUrl();
    if (!collectorUrl || !secret) {
        return refuse(reply, 503);
    }

    const visitor = visitorOf(request, url, clientAddress);
    if (!(await senders.allow(visitor.ip, visitor.host, secret))) {
        return refuse(reply, 429);
    }

    const forwarded = await forward(collectorUrl, secret, {
        token: formText(form, 'token'),
        stamp: formText(form, 'stamp'),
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
