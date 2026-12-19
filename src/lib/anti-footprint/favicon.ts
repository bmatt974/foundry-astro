/**
 * Whether a website has a favicon: the ONE place that answers it. The
 * themes ask before printing the `<link rel="icon">` and before
 * shipping the file; the build's head guard asks before requiring
 * them. A personal-type website may have none at first, so absence is
 * legitimate when it is declared, and a refusal when it is not.
 *
 * Today the only declaration is the anti-footprint preset the website
 * draws (`fresh-install` on wp-classic ships none, for instance). It
 * is meant to become a parameter of the website sent by the API: add
 * the field to {@link FaviconWebsite} and read it here first, the
 * callers do not change.
 */
import type { FakeResponseSpec, SeoExtras, ThemeAntiFootprint } from './types.ts';

export interface FaviconWebsite {
    slug: string;
    fingerprint_preset?: string | null;
}

export function websiteHasFavicon(theme: ThemeAntiFootprint, website: FaviconWebsite): boolean {
    return theme.presetHasFavicon(website.slug, website.fingerprint_preset ?? null);
}

/**
 * Out of a theme's fake responses, the files its head links as the
 * favicon, and nothing else: not the `/favicon.ico` mirror the head
 * does not name, not the touch icon, not a fake CMS endpoint.
 */
export function linkedFaviconResponses(extras: SeoExtras, responses: FakeResponseSpec[]): FakeResponseSpec[] {
    const hrefs = new Set(
        (extras.extraLinks ?? [])
            .filter((link) => link.rel.toLowerCase().split(/\s+/).includes('icon'))
            .map((link) => link.href.split(/[?#]/)[0]),
    );

    return responses.filter((response) => hrefs.has(response.urlPath));
}
