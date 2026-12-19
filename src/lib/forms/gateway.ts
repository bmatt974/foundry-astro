/**
 * The one door of every form, on both runtimes: the Node middleware
 * (`src/middleware.ts`) and the edge worker (`src/edge/worker.ts`) hand
 * it each request with the website's theme, and it answers those that
 * are a form's, through the dialect of that theme.
 *
 *   - the theme's script asks for a timing stamp when the visitor
 *     first touches a form;
 *   - a form is posted: by the script (a short answer it reads), or by
 *     the browser itself (a page);
 *   - the confirmation page of one stored submission is opened, from
 *     the redirect that follows a post without JavaScript (so a reload
 *     does not resend). Its address carries a signed, short-lived
 *     receipt: no address of the website says "sent" on its own. A
 *     failure is answered directly with a page that says so; the
 *     browser's back button returns to the form with its text;
 *   - a link of a newsletter mail (`?k=` on one of the paths of
 *     `newsletter-paths.ts`, where the API builds them).
 *
 * Anything else returns null: the website answers it as if this code
 * did not exist, so probing a form's address says nothing about it.
 */
import { relayContactMessage } from '../contact-form.ts';
import {
    backLink,
    escapeHtml,
    formText,
    htmlPage,
    isForeignOrigin,
    isFormToken,
    isFormContentType,
    issueReceipt,
    issueStamp,
    readForm,
    readReceipt,
    relaySecret,
    seeOther,
    type FormRequest,
} from '../form-relay.ts';
import { useTranslations } from '../i18n/index.ts';
import { handleNewsletterLink, relaySignup } from '../newsletter.ts';
import { matchNewsletterPath } from '../newsletter-paths.ts';
import type { FormDialect, FormKind } from './dialect.ts';
import { fromOpaque, toOpaque } from './opaque.ts';
import { formDialectOf } from './registry.ts';
import { postedKind, printStamp, readContext, readSubmission } from './submission.ts';

export interface GatewayRequest extends FormRequest {
    /** The website's theme. */
    template: string | null | undefined;
}

export async function handleFormRequest(args: GatewayRequest): Promise<Response | null> {
    const { request, url } = args;
    const dialect = formDialectOf(args.template);

    if (request.method !== 'GET' && request.method !== 'POST') {
        return null;
    }
    // `//host/…` is a path here and another website in a link or a redirect: no form of ours is there.
    if (url.pathname.startsWith('//')) {
        return null;
    }
    if (url.searchParams.has('k') && matchNewsletterPath(url.pathname)) {
        return handleNewsletterLink({ ...args, dialect });
    }
    const path = url.pathname.replace(/(.)\/$/, '$1');
    const isEndpoint = path === dialect.contact.path || path === dialect.newsletter.path;
    const isPage = !isEndpoint && (dialect.contact.path === null || dialect.newsletter.path === null);
    if (!isEndpoint && !isPage) {
        return null;
    }
    if (request.method === 'GET') {
        return url.searchParams.has(dialect.receiptParam)
            ? confirmation(dialect, url, isPage)
            : handleStampQuery(dialect, url);
    }
    if (!isPage) {
        return handlePost(dialect, args, await readForm(request));
    }

    // Any page may receive a post that is not a form of ours: read a copy, and leave what we do not know untouched.
    const form = isFormContentType(request.headers.get('content-type')) ? await readForm(request.clone()) : null;

    return form instanceof FormData && isOwnForm(dialect, url.pathname, form) ? handlePost(dialect, args, form) : null;
}

/**
 * Whether a post names one of this theme's forms AND carries a form
 * token as this theme prints it. Whether the token is genuine is
 * Foundry's call.
 */
function isOwnForm(dialect: FormDialect, pathname: string, form: FormData): boolean {
    const kind = postedKind(dialect, pathname, form);

    return kind !== null && isFormToken(readContext(dialect, formText(form, dialect[kind].fields.context))?.token);
}

async function handleStampQuery(dialect: FormDialect, url: URL): Promise<Response | null> {
    const asked = dialect.stampAsked(url, null);

    return asked === null ? null : stampAnswer(dialect, asked);
}

/** @param form  the posted fields, or the status the body was refused with */
async function handlePost(dialect: FormDialect, args: GatewayRequest, form: FormData | number): Promise<Response> {
    const { request, url } = args;
    const unknown = { kind: 'contact', locale: 'en' } as const;
    if (isForeignOrigin(request, url)) {
        return answer(dialect, args, unknown, 403);
    }
    if (typeof form === 'number') {
        return answer(dialect, args, unknown, form);
    }

    const asked = dialect.stampAsked(url, form);
    if (asked !== null) {
        return stampAnswer(dialect, asked);
    }

    const kind = postedKind(dialect, url.pathname, form);
    if (kind === null) {
        return answer(dialect, args, unknown, 422);
    }
    const submission = readSubmission(dialect, kind, form, url.pathname);
    if (submission === null) {
        const context = readContext(dialect, formText(form, dialect[kind].fields.context));
        return answer(dialect, args, { kind, locale: context?.locale ?? 'en' }, 422);
    }

    const status = await (kind === 'contact' ? relayContactMessage : relaySignup)(submission, args);
    if (status === 200 && !dialect.isScripted(request, url)) {
        const receipt = toOpaque(await issueReceipt({ kind, locale: submission.locale, page: submission.page }, relaySecret()!), dialect.alphabet)!;

        return seeOther(`${url.pathname}?${new URLSearchParams({ [dialect.receiptParam]: receipt }).toString()}`);
    }

    return answer(dialect, args, { kind, locale: submission.locale }, status);
}

/** Tell the outcome: to the theme's script, or as a page of its own. */
function answer(dialect: FormDialect, { request, url }: FormRequest, about: { kind: FormKind; locale: string }, status: number): Response {
    const ok = status === 200;
    const outcome = { ok, sentence: sentence(dialect, about.kind, about.locale, ok), status };

    return dialect.isScripted(request, url)
        ? dialect.outcomeReply(outcome)
        : htmlPage(dialect.page({
            ...outcome,
            locale: about.locale,
            extra: `<p>${escapeHtml(useTranslations(about.locale)(`themeForms.${dialect.theme}.errorBack`))}</p>`,
        }), status);
}

function sentence(dialect: FormDialect, kind: FormKind, locale: string, ok: boolean): string {
    return useTranslations(locale)(`themeForms.${dialect.theme}.${kind}.${ok ? 'sent' : 'error'}`);
}

/**
 * The confirmation a receipt opens, at the address its form posts to
 * and nowhere else. An old, altered or displaced one confirms nothing: a page is then shown as if the parameter were not there,
 * and an endpoint, which is no page, sends home.
 */
async function confirmation(dialect: FormDialect, url: URL, isPage: boolean): Promise<Response | null> {
    const receipt = await readReceipt(fromOpaque(url.searchParams.get(dialect.receiptParam) ?? '', dialect.alphabet), relaySecret());
    const here = url.pathname.replace(/(.)\/$/, '$1');
    if (receipt === null || (dialect[receipt.kind].path ?? receipt.page.replace(/(.)\/$/, '$1')) !== here) {
        return isPage ? null : seeOther('/');
    }
    return htmlPage(dialect.page({
        ok: true,
        sentence: sentence(dialect, receipt.kind, receipt.locale, true),
        status: 200,
        locale: receipt.locale,
        extra: backLink(receipt.page, useTranslations(receipt.locale)(`themeForms.${dialect.theme}.back`)),
    }), 200);
}

async function stampAnswer(dialect: FormDialect, asked: string): Promise<Response> {
    const secret = relaySecret();
    const stamp = secret === null ? null : await issueStamp(readContext(dialect, asked)?.token ?? null, secret);

    return dialect.stampReply(stamp === null ? null : printStamp(dialect, stamp), stamp !== null ? 200 : secret === null ? 503 : 400);
}
