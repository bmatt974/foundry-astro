/**
 * The `action` values the API still ships with a contact form block.
 * Kept equal to `ContactFormComposer::ACTION_PATHS` on the Laravel
 * side, whose test reads this file.
 *
 * Nothing is posted there any more: these six words are the same for
 * every theme, so each theme's forms post to an address of its own
 * (`themes/<name>/form-dialect.ts`), and a tree whose forms still post
 * here is refused (`forms/tree-guard.ts`). This file goes away the day
 * the API stops shipping them; until then, the Laravel test passing on
 * it says the two lists are equal, not that these paths are answered.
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
