/**
 * Contact form block. Pure TS, no Astro markup: each theme's
 * `ContactForm.astro` imports from here and renders its own
 * CMS-authentic shape.
 *
 * The split of the dumb-front contract: the API decides the intro
 * sentence, the subjects offered and the field lengths; the front only
 * labels the controls through its dictionaries. Where the form posts
 * and what its fields are called is the theme's own form dialect
 * (`lib/forms/dialect.ts`): the `action` and `honeypot` the payload
 * still carries are the same handful of words for every theme, and are
 * not printed. No address is involved anywhere: the form posts to this
 * website's own server side.
 */
import type { PageBlock } from '../foundry.ts';
import type { ContactSubject } from '../forms/dialect.ts';
import { anchorIdFor } from '../toc.ts';

/** Subject slugs the dictionaries can label; any other is not offered. */
export const CONTACT_SUBJECTS: readonly ContactSubject[] = ['general', 'report_content', 'my_data'];

export interface ContactFormContent {
    title?: string;
    /** Markdown, one or two sentences written by the API. */
    intro?: string;
    /** Signed by the API at build time; printed through `printForm`. */
    token: string;
    subjects: ContactSubject[];
    limits: { name: number; email: number; message: number };
    anchorId?: string;
}

const DEFAULT_LIMITS = { name: 120, email: 254, message: 5000 };

/**
 * Null when the payload cannot make a working form: no token (the API
 * has no signing secret), or no subject the dictionaries can label. A
 * form that cannot be sent is not printed.
 */
export function parseContactForm(block: PageBlock): ContactFormContent | null {
    const content = (block.content ?? {}) as Record<string, unknown>;
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

    const token = text(content.token);
    if (!token) {
        return null;
    }

    const offered = Array.isArray(content.subjects) ? content.subjects : [];
    const subjects = CONTACT_SUBJECTS.filter((subject) => offered.includes(subject));
    if (subjects.length === 0) {
        return null;
    }

    const rawLimits = (content.limits ?? {}) as Record<string, unknown>;
    const limit = (key: keyof typeof DEFAULT_LIMITS): number => {
        const value = rawLimits[key];
        return Number.isInteger(value) && (value as number) > 0 ? (value as number) : DEFAULT_LIMITS[key];
    };

    const title = text(content.title);

    return {
        title,
        intro: text(content.intro),
        token,
        subjects,
        limits: { name: limit('name'), email: limit('email'), message: limit('message') },
        anchorId: title ? anchorIdFor(block, title) : undefined,
    };
}
