/**
 * Newsletter sign-up block. Pure TS, no Astro markup: each theme's
 * `NewsletterSignup.astro` imports from here and renders its own
 * CMS-authentic shape.
 *
 * The split of the dumb-front contract: every sentence a visitor
 * AGREES to is the API's (the intro, the wording of the partner-offers
 * box, the legal line), and travels back with the form, sealed by the
 * API, so what is stored as proof of consent is what was printed. The
 * front only labels the controls (the address field, the button, the
 * two status lines) through its dictionaries. Where the form posts and
 * what its fields are called is the theme's own form dialect
 * (`lib/forms/dialect.ts`), never the payload.
 *
 * The box is NEVER ticked by the markup: partner offers are a choice
 * the visitor makes, and the address alone subscribes.
 */
import type { PageBlock } from '../foundry.ts';
import { anchorIdFor } from '../toc.ts';

export interface NewsletterSignupContent {
    title?: string;
    /** Markdown, one or two sentences written by the API: what subscribing means. */
    intro: string;
    /** Plain text: the exact wording of the optional partner-offers box. */
    partnerLabel: string;
    /** Markdown: the line under the form (confirmation, leaving, privacy page). */
    legal: string;
    /** Signed by the API at build time; printed through `printForm`. */
    token: string;
    /** The three texts above, sealed by the API; printed through `printForm`. */
    wording: string;
    limits: { email: number };
    /** Distinguishes the ids of two sign-up blocks on one page. */
    uid: string;
    anchorId?: string;
}

const DEFAULT_EMAIL_LIMIT = 254;

/**
 * Null when the payload cannot make a working, provable sign-up: no
 * token, or any of the consent texts or their seal missing. A form whose consent could not
 * be proven is not printed.
 */
export function parseNewsletterSignup(block: PageBlock): NewsletterSignupContent | null {
    const content = (block.content ?? {}) as Record<string, unknown>;
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined);

    const token = text(content.token);
    const wording = text(content.wording);
    const intro = text(content.intro);
    const partnerLabel = text(content.partner_label);
    const legal = text(content.legal);
    if (!token || !wording || !intro || !partnerLabel || !legal) {
        return null;
    }
    if (!/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(wording)) {
        return null;
    }

    const rawLimit = ((content.limits ?? {}) as Record<string, unknown>).email;
    const title = text(content.title);

    return {
        title,
        intro,
        partnerLabel,
        legal,
        token,
        wording,
        limits: { email: Number.isInteger(rawLimit) && (rawLimit as number) > 0 ? (rawLimit as number) : DEFAULT_EMAIL_LIMIT },
        uid: String(block.id ?? block.position ?? 0).replace(/[^A-Za-z0-9_-]/g, ''),
        anchorId: title ? anchorIdFor(block, title) : undefined,
    };
}
