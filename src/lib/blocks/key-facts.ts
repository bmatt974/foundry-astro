/**
 * Key Facts block — title + label/value pairs. Pure TS, no Astro
 * markup. Each theme's `KeyFacts.astro` imports from here and renders
 * its own CMS-authentic shape (WP `wp-block-table`, Drupal field
 * group, html5up `.box`, etc.).
 */
import type { PageBlock } from '../foundry.ts';
import { anchorIdFor } from '../toc.ts';

export interface KeyFact {
    label: string;
    value: string;
    /** Path of a page of this website the value links to (the contact
     *  form on a legal notice). Never an address, never another site. */
    href?: string;
}

/**
 * Details the API drew into an image so that a person reads them and
 * a parser of the page does not (the owner's details on a legal
 * notice in `owner_image` mode). The payload carries them in no other
 * form, and a theme must add none: empty `alt`, no caption, no title.
 */
export interface KeyFactsImage {
    /** Always a `data:image/png;base64,` URI: no address to crawl or index. */
    src: string;
    width: number;
    height: number;
}

export interface KeyFactsContent {
    title?: string;
    facts: KeyFact[];
    image?: KeyFactsImage;
    /** Free-form rows the Laravel renderer used to ship when a draft
     *  carries plain strings instead of label/value pairs. Themes
     *  decide whether to render them differently from structured
     *  facts (basic shows them as a bare line, WP wraps them in a
     *  `<li>` etc.). Empty when every fact is a structured pair. */
    freeForm: string[];
    anchorId?: string;
}

/**
 * Parse KeyFacts content. Accepts a mixed array of `{label, value}`
 * objects and plain strings; the strings flow into `freeForm` so the
 * theme can render them however it wants (or skip them).
 */
export function parseKeyFacts(block: PageBlock): KeyFactsContent {
    const content = (block.content ?? {}) as Record<string, unknown>;
    const raw = (content.facts ?? []) as unknown[];
    const facts: KeyFact[] = [];
    const freeForm: string[] = [];

    for (const entry of raw) {
        if (typeof entry === 'string' && entry !== '') {
            freeForm.push(entry);
            continue;
        }
        if (entry === null || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        if (typeof obj.label !== 'string' || obj.label === '') continue;
        if (typeof obj.value !== 'string' || obj.value === '') continue;
        const href = internalPath(obj.href);
        facts.push(href === undefined ? { label: obj.label, value: obj.value } : { label: obj.label, value: obj.value, href });
    }

    const title = typeof content.title === 'string' && content.title !== '' ? content.title : undefined;

    return {
        title,
        facts,
        image: parseImage(content.image),
        freeForm,
        anchorId: title ? anchorIdFor(block, title) : undefined,
    };
}

/**
 * Only a path of this origin is a link: no scheme (so no `mailto:`),
 * no protocol-relative `//host`.
 */
function internalPath(raw: unknown): string | undefined {
    return typeof raw === 'string' && /^\/(?!\/)[^\s\\]*$/.test(raw) ? raw : undefined;
}

const INLINE_PNG = 'data:image/png;base64,';

/**
 * Only an inline PNG with real dimensions is accepted: an image at an
 * address would be a file a crawler can fetch and index on its own.
 */
function parseImage(raw: unknown): KeyFactsImage | undefined {
    if (raw === null || typeof raw !== 'object') return undefined;
    const { src, width, height } = raw as Record<string, unknown>;
    if (typeof src !== 'string' || !src.startsWith(INLINE_PNG) || src.length === INLINE_PNG.length) return undefined;
    if (!Number.isInteger(width) || !Number.isInteger(height)) return undefined;
    if ((width as number) <= 0 || (height as number) <= 0) return undefined;

    return { src, width: width as number, height: height as number };
}
