/**
 * Single source of truth for the root-level paths of the newsletter:
 * a sign-up form posts to one of them, and the links of the mails
 * (confirm, unsubscribe, withdraw partner offers) open the same one.
 * Each website draws its own (the API ships it as the block's `action`
 * and builds the links on it); the handler accepts ANY of them, so a
 * link mailed before a website was renamed keeps working.
 *
 * Mirrors `NewsletterFormComposer::ACTION_PATHS` on the Laravel side:
 * a test over there reads this file and fails when the two lists
 * differ.
 *
 * Consumers: `src/middleware.ts`, `lib/edge-config.ts` (the paths that
 * reach an edge deployment's worker), and whatever compute a deployment puts in front of
 * the static files, which must route them (GET and POST) to the
 * server side.
 *
 * MUST stay dependency-free, like `contact-paths.ts`.
 */

export const NEWSLETTER_PATHS = [
    'newsletter-signup',
    'list-signup',
    'signup-submit',
    'email-signup',
    'join-submit',
    'subscribe-form',
] as const;

/** The form took the request: a confirmation mail is on its way, or the address was known already. */
export const NEWSLETTER_STATUS_PENDING = 'pending';

/** It did not, whatever the reason. */
export const NEWSLETTER_STATUS_ERROR = 'error';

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
