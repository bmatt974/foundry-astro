/**
 * What the API payload carried for the two head tags the front cannot
 * make up: a description and a social image. `SeoCore.astro` records
 * it for each page it prerenders; the build's head guard reads it back
 * to tell a page the API left empty (a content gap, reported) from a
 * template that lost a tag it had the value for (a refusal).
 *
 * The record sits next to the build, outside the served `client/`
 * directory: one JSON line per page, keyed by its path.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface HeadPayload {
    /** The payload held a description (meta description or snippet). */
    description: boolean;
    /** The payload held an image usable as the social image. */
    image: boolean;
}

export const HEAD_PAYLOAD_FILE = 'head-payload.jsonl';

/**
 * What a payload carries, read from its RAW fields and from nothing
 * the template computes: if the chain that prints the tags broke, the
 * record must still say the value was there, so the guard refuses
 * instead of excusing every page. An empty string is no value.
 */
export function headPayloadOf(source: {
    descriptions: ReadonlyArray<string | null | undefined>;
    images: ReadonlyArray<string | null | undefined>;
}): HeadPayload {
    const carries = (values: ReadonlyArray<string | null | undefined>): boolean =>
        values.some((value) => typeof value === 'string' && value.trim() !== '');

    return { description: carries(source.descriptions), image: carries(source.images) };
}

function decoded(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/**
 * `/fr/colisee/` and `fr/colisee/index.html` both name `/fr/colisee`;
 * so do `/fr/colis%C3%A9e` and `fr/colisée/index.html`, the URL and the
 * file of one page.
 */
export function normalisePagePath(value: string): string {
    const trimmed = decoded(value)
        .normalize('NFC')
        .replace(/\\/g, '/')
        .replace(/(^|\/)index\.html$/, '')
        .replace(/\.html$/, '')
        .replace(/^\/+|\/+$/g, '');

    return `/${trimmed}`;
}

export function recordHeadPayload(buildRoot: string, pagePath: string, payload: HeadPayload): void {
    fs.mkdirSync(buildRoot, { recursive: true });
    fs.appendFileSync(
        path.join(buildRoot, HEAD_PAYLOAD_FILE),
        `${JSON.stringify({ path: normalisePagePath(pagePath), ...payload })}\n`,
    );
}

/** Page path → what its payload carried; empty when nothing was recorded. */
export function readHeadPayloads(buildRoot: string): Map<string, HeadPayload> {
    const payloads = new Map<string, HeadPayload>();
    let raw: string;
    try {
        raw = fs.readFileSync(path.join(buildRoot, HEAD_PAYLOAD_FILE), 'utf-8');
    } catch {
        return payloads;
    }
    for (const line of raw.split('\n')) {
        if (line.trim() === '') {
            continue;
        }
        const entry = JSON.parse(line) as { path: string } & HeadPayload;
        payloads.set(entry.path, { description: entry.description === true, image: entry.image === true });
    }

    return payloads;
}
