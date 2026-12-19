/**
 * Between a form as a theme prints it and the one {@link Submission}
 * the shared code works on, in both directions. Used by the blocks
 * (what to print) and by the gateway (what came back).
 */
import { MAX_FIELD_CHARS, formText, safeLocale, safeReturnPath } from '../form-relay.ts';
import type { ContactSubject, FormDialect, FormKind, Submission } from './dialect.ts';
import { fromOpaque, toOpaque } from './opaque.ts';

/**
 * The name the honeypot is forwarded under: the API recognises its own
 * list (`FormProtection::HONEYPOT_FIELDS`), whatever the page calls it.
 */
export const API_HONEYPOT_FIELD = 'fq_a7';

/** The sealed wording is a few hundred characters of text. */
const MAX_WORDING_CHARS = 8_000;

const SEPARATOR = '|';

// ─── Printing ──────────────────────────────────────────────────

/** The value of the context field; null when the API's token is not one a form can be sent with. */
export function printContext(dialect: FormDialect, kind: FormKind, context: { token: string; locale: string; page: string }): string | null {
    const page = dialect[kind].path === null ? '' : context.page;
    const opaque = toOpaque([context.locale, page, context.token].join(SEPARATOR), dialect.alphabet);

    return opaque === null ? null : dialect.contextPrefix + opaque;
}

/** What a block prints to make its form work; null when there is no form, or none that could be sent. */
export function printForm(
    dialect: FormDialect,
    kind: FormKind,
    form: { token: string; wording?: string } | null,
    where: { locale: string; page: string },
): { action: string; context: string; wording: string } | null {
    const context = form === null ? null : printContext(dialect, kind, { ...where, token: form.token });
    const wording = form?.wording === undefined ? '' : toOpaque(form.wording, dialect.alphabet);

    return context === null || wording === null ? null : { action: dialect[kind].path ?? where.page, context, wording };
}

/** A stamp (`s1.{website}.{issued}.…`) as the theme's field shows it. */
export function printStamp(dialect: FormDialect, stamp: string): string | null {
    const opaque = toOpaque(stamp, dialect.alphabet);

    return opaque === null || !dialect.dressStamp ? opaque : dialect.dressStamp.write(opaque, stamp.split('.')[2]);
}

// ─── Reading ───────────────────────────────────────────────────

/** What a context value carries; null when it is not one this theme prints. */
export function readContext(dialect: FormDialect, value: string | null): { token: string; locale: string; page: string } | null {
    if (value === null || !value.startsWith(dialect.contextPrefix)) {
        return null;
    }
    const parts = fromOpaque(value.slice(dialect.contextPrefix.length), dialect.alphabet)?.split(SEPARATOR);

    return parts?.length === 3 ? { locale: safeLocale(parts[0]), page: safeReturnPath(parts[1]), token: parts[2] } : null;
}

/** Absent stays absent; anything that is not a stamp of ours goes on as it came, for the API to refuse as forged. */
function readStamp(dialect: FormDialect, value: string | null): string | null {
    if (value === null) {
        return null;
    }
    return fromOpaque(dialect.dressStamp ? dialect.dressStamp.read(value) : value, dialect.alphabet) ?? value;
}

/** Which of the two forms was posted here; null when neither is. */
export function postedKind(dialect: FormDialect, pathname: string, form: FormData): FormKind | null {
    const answers = (kind: FormKind): boolean => {
        const { path, marker } = dialect[kind];
        return (path === null || path === pathname.replace(/(.)\/$/, '$1')) && (!marker || marker.pattern.test(formText(form, marker.field) ?? ''));
    };

    return answers('contact') ? 'contact' : answers('newsletter') ? 'newsletter' : null;
}

/**
 * The submission a posted form is, read with the names of the
 * website's own theme. Null when it is not a form that theme prints:
 * a browser sends every text field of a form, empty or not, so a
 * missing one (the honeypot included) means the form is not ours.
 */
export function readSubmission(dialect: FormDialect, kind: FormKind, form: FormData, pathname: string): Submission | null {
    const shape = dialect[kind];
    const context = readContext(dialect, formText(form, shape.fields.context));
    if (context === null) {
        return null;
    }

    const text = (name: string): string => formText(form, name) ?? '';
    const common = {
        token: context.token,
        stamp: readStamp(dialect, formText(form, shape.fields.stamp)),
        locale: context.locale,
        page: shape.path === null ? safeReturnPath(pathname) : context.page,
    };

    if (kind === 'contact') {
        const { fields, subjects } = dialect.contact;
        const subject = readSubject(subjects, text(fields.subject));
        if (subject === null || !hasAll(form, [fields.stamp, fields.honeypot, fields.name, fields.email, fields.subject, fields.message])) {
            return null;
        }
        return {
            ...common,
            wording: null,
            fields: {
                name: text(fields.name),
                email: text(fields.email),
                subject: subject.slug,
                message: withSubjectLine(subject.line, text(fields.message)),
                [API_HONEYPOT_FIELD]: text(fields.honeypot),
            },
        };
    }

    const { fields } = dialect.newsletter;
    if (!hasAll(form, [fields.stamp, fields.honeypot, fields.email, fields.wording])) {
        return null;
    }
    return {
        ...common,
        wording: fromOpaque(text(fields.wording), dialect.alphabet)?.slice(0, MAX_WORDING_CHARS) ?? null,
        fields: {
            email: text(fields.email),
            [API_HONEYPOT_FIELD]: text(fields.honeypot),
            // Consent is the box as this theme prints it, ticked: anything else is no consent.
            ...(isTicked(form, fields.partnerOffers, dialect.newsletter.partnerOffersValue) ? { partner_offers: '1' } : {}),
        },
    };
}

/** The one value a ticked box posts, once. */
function isTicked(form: FormData, name: string, value: string): boolean {
    const posted = form.getAll(name);

    return posted.length === 1 && posted[0] === value;
}

function hasAll(form: FormData, names: string[]): boolean {
    return names.every((name) => typeof form.get(name) === 'string');
}

/**
 * The API files a message under one of its own subjects. A theme that
 * offers a list posts one of them under a value of its own; a theme
 * whose CMS has a free text field sends the visitor's words, which
 * are kept as the first line of the message and filed as general.
 */
function readSubject(subjects: FormDialect['contact']['subjects'], posted: string): { slug: ContactSubject; line: string } | null {
    if (subjects === null) {
        return { slug: 'general', line: posted.trim() };
    }
    const slug = (Object.keys(subjects) as ContactSubject[]).find((candidate) => subjects[candidate] === posted);

    return slug === undefined ? null : { slug, line: '' };
}

/** An empty message stays empty: the API refuses it, and a subject alone must not pass for one. */
function withSubjectLine(line: string, message: string): string {
    return line === '' || message.trim() === '' ? message : `${line}\n\n${message}`.slice(0, MAX_FIELD_CHARS);
}
