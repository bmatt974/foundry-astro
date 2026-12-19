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
 *   - `lib/edge-config.ts` lists them among the paths that reach the
 *     worker of an edge deployment before any file;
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

/**
 * The patterns that send these paths to the worker of an edge
 * deployment: both spellings {@link matchContactPath} accepts, so the
 * static side never answers `/{path}/` in the worker's place.
 */
export function contactRouteIncludes(): string[] {
    return CONTACT_FORM_PATHS.flatMap((path) => [`/${path}`, `/${path}/`]);
}
