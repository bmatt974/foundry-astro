/**
 * Single source of truth for the root-level paths the links of the
 * newsletter's mails open (confirm, unsubscribe, withdraw partner
 * offers). The API builds them, on a path drawn per website; the
 * handler accepts ANY of them, so a link mailed before a website was
 * renamed keeps working. They answer a link (`?k=`) and nothing else:
 * the sign-up form posts where its theme says (`forms/dialect.ts`).
 *
 * Mirrors `NewsletterFormComposer::ACTION_PATHS` on the Laravel side:
 * a test over there reads this file and fails when the two lists
 * differ.
 *
 * Consumers: `lib/forms/gateway.ts` and `lib/edge-config.ts` (the
 * paths that reach an edge deployment's worker).
 *
 * MUST stay dependency-free, like `affiliate-prefixes.ts`.
 */

export const NEWSLETTER_PATHS = [
    'newsletter-signup',
    'list-signup',
    'signup-submit',
    'email-signup',
    'join-submit',
    'subscribe-form',
] as const;

/** True for exactly `/{path}` (an optional trailing slash aside). */
export function matchNewsletterPath(pathname: string): boolean {
    const segments = pathname.split('/').filter(Boolean);
    return segments.length === 1 && (NEWSLETTER_PATHS as readonly string[]).includes(segments[0]);
}

/**
 * The patterns that send these paths to the worker of an edge
 * deployment: both spellings {@link matchNewsletterPath} accepts
 * (with and without a trailing slash).
 */
export function newsletterRouteIncludes(): string[] {
    return NEWSLETTER_PATHS.flatMap((path) => [`/${path}`, `/${path}/`]);
}
