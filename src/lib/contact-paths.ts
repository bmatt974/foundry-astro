/**
 * Single source of truth for the root-level paths a contact form may
 * post to. Each website draws one of them (the API ships it as the
 * block's `action`), so the fleet's forms do not all post to the same
 * address; the handler accepts ANY of them, so a page built before a
 * website was renamed keeps working.
 *
 * Mirrors `ContactFormComposer::ACTION_PATHS` on the Laravel side: a
 * test over there reads this file and fails when the two lists differ.
 *
 * Three consumers:
 *   - `src/middleware.ts` matches incoming URLs against it;
 *   - `astro.config.mjs` adds them to the Cloudflare `_routes.json`,
 *     so the worker runs on these paths too;
 *   - whatever compute a deployment puts in front of the static files
 *     must route them (GET and POST) to the server side.
 *
 * MUST stay dependency-free, like `affiliate-prefixes.ts`.
 */

export const CONTACT_FORM_PATHS = [
    'form-submit',
    'send-message',
    'post-message',
    'contact-submit',
    'message-send',
    'submit-form',
] as const;

/** True for exactly `/{path}` (an optional trailing slash aside). */
export function matchContactPath(pathname: string): boolean {
    const segments = pathname.split('/').filter(Boolean);
    return segments.length === 1 && (CONTACT_FORM_PATHS as readonly string[]).includes(segments[0]);
}

/** `_routes.json` include patterns for the Cloudflare adapter. */
export function contactRouteIncludes(): string[] {
    return CONTACT_FORM_PATHS.map((path) => `/${path}`);
}
