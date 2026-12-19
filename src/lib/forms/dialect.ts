/**
 * The public shape of a theme's forms: everything about them that a
 * visitor or a crawler can fetch. One per theme
 * (`src/themes/<name>/form-dialect.ts`), in the idiom of the CMS the
 * theme imitates, and nothing of it shared with another theme.
 *
 * What a form DOES (tokens, stamps, honeypot, limits, relay to the
 * API) is common and lives on the server side only: `gateway.ts` reads
 * a request through the dialect of the website's theme and hands one
 * {@link Submission} to `contact-form.ts` or `newsletter.ts`.
 *
 * What the browser needs travels in as few fields as possible: the
 * language and the page are carried inside the form token's own field
 * (see `submission.ts`), the website is the Host header.
 *
 * MUST stay free of Astro imports: the edge worker bundles the dialects.
 */
import type { Dictionary } from '../i18n/types.ts';
import type { Alphabet } from './opaque.ts';

export type FormKind = 'contact' | 'newsletter';

/** A subject the API knows (`ContactSubject` there). */
export type ContactSubject = 'general' | 'report_content' | 'my_data';

/** One posted form, whatever names and places its theme gave the parts. */
export interface Submission {
    token: string | null;
    stamp: string | null;
    locale: string;
    /** The page the form is on, a plain path of this origin. */
    page: string;
    /** Newsletter: the consent texts as the API sealed them. */
    wording: string | null;
    /** Under the names the API reads. */
    fields: Record<string, string>;
}

/** Field names every form has. */
interface CommonFields {
    /** Carries the form token, the language and, unless the address says it, the page. */
    context: string;
    /** Empty in the page; filled by the theme's script on the first touch. */
    stamp: string;
    /** The field no person fills. */
    honeypot: string;
    email: string;
}

interface FormShape<Fields> {
    /** Where the form posts; null when it posts to the address of its own page. */
    path: string | null;
    /** A field that names the form, for forms that share an address. */
    marker?: { field: string; pattern: RegExp };
    fields: Fields;
}

export interface ContactFields extends CommonFields {
    name: string;
    subject: string;
    message: string;
}

export interface NewsletterFields extends CommonFields {
    partnerOffers: string;
    wording: string;
}

/** What a visitor is told after a form or a mailed link. */
export interface Outcome {
    ok: boolean;
    sentence: string;
    status: number;
}

export interface OutcomePage extends Outcome {
    locale: string;
    /** What follows the sentence, already HTML. */
    extra: string;
}

export interface FormDialect {
    /** The theme, as the dictionaries key its words (`themeForms`). */
    theme: keyof Dictionary['themeForms'];
    contact: FormShape<ContactFields> & {
        /** The value each subject is posted as; null when the subject is the visitor's own words. */
        subjects: Record<ContactSubject, string> | null;
    };
    newsletter: FormShape<NewsletterFields> & {
        /** What the partner-offers box posts when it is ticked: the only value that is consent. */
        partnerOffersValue: string;
    };

    /** How the opaque values are written. */
    alphabet: Alphabet;
    /** Put in front of the context value. */
    contextPrefix: string;
    /** The stamp as its field shows it, when the idiom adds something to the opaque value. */
    dressStamp?: { write(opaque: string, issuedAt: string): string; read(value: string): string };

    /** The theme's script asks for a stamp: the context value it sent, null when this is not that request. */
    stampAsked(url: URL, form: FormData | null): string | null;
    /** The answer to it; `stamp` is null when none could be issued. */
    stampReply(stamp: string | null, status: number): Response;

    /** Whether the theme's script sent this form (else: a browser without JavaScript). */
    isScripted(request: Request, url: URL): boolean;
    /** The answer its script reads. */
    outcomeReply(outcome: Outcome): Response;

    /** Query parameter of the confirmation a visitor without JavaScript is redirected to. */
    receiptParam: string;
    /** The whole page shown outside any page of the website. */
    page(outcome: OutcomePage): string;
    /**
     * The button of a mailed link's page, with the hidden field that
     * tells it from a mail client's own POST. `html` receives a label
     * already escaped.
     */
    linkButton: { name: string; value: string; html(label: string): string };
}
