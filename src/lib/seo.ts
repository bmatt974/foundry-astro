/**
 * Theme-agnostic helpers for building SEO surfaces (canonical URLs,
 * hreflang alternates, JSON-LD graphs). The `themes/<name>/Seo.astro`
 * component composes these into the actual <head> markup so each theme
 * keeps full control over which meta tags it emits.
 */

import type { Page, TenantResolution, WebsiteLocale } from './foundry.ts';
import { useRoutes } from './routes.ts';

type TenantContext = {
    website: TenantResolution['website'];
    locales: TenantResolution['locales'];
    defaultLocale: TenantResolution['default_locale'];
};

/**
 * Absolute URL for a (locale, slug) pair, using the WebsiteLocale's
 * base_url which already accounts for hostname + path_prefix. Returns
 * null when the slug is missing or the locale isn't configured on the
 * website.
 */
export function pageUrl(
    tenant: TenantContext,
    locale: string,
    slug: string | null | undefined,
): string | null {
    const wsLocale = tenant.locales.find((l) => l.locale === locale);
    if (!wsLocale || slug === null || slug === undefined) {
        return null;
    }

    const path = slug.startsWith('/') ? slug : `/${slug}`;

    return `${wsLocale.base_url}${path}`;
}

export function siteUrl(tenant: TenantContext, locale: string): string | null {
    return tenant.locales.find((l) => l.locale === locale)?.base_url ?? null;
}

/**
 * `<link rel="alternate" hreflang="X" href="Y">` candidates for the
 * language switcher, plus an `x-default` entry pointing at the
 * website's default locale. Empty when the page is single-locale.
 */
export interface HreflangAlternate {
    hreflang: string;
    href: string;
}

export function alternateUrls(
    tenant: TenantContext,
    available: ReadonlyArray<{ locale: string; slug: string | null }>,
): HreflangAlternate[] {
    const entries: HreflangAlternate[] = [];
    let defaultEntry: HreflangAlternate | null = null;

    for (const al of available) {
        const url = pageUrl(tenant, al.locale, al.slug);
        if (!url) {
            continue;
        }
        const entry = { hreflang: al.locale, href: url };
        entries.push(entry);
        if (al.locale === tenant.defaultLocale) {
            defaultEntry = entry;
        }
    }

    if (defaultEntry !== null) {
        entries.push({ hreflang: 'x-default', href: defaultEntry.href });
    }

    return entries;
}

/**
 * Build a JSON-LD `@graph` block with WebSite + Article + BreadcrumbList
 * + Place/Destination nodes when the corresponding data is available.
 * Empty nodes (no translation, no parent, …) are skipped, and so is any
 * node the site's level does not allow. Null when nothing is left: the
 * page then carries no JSON-LD script at all.
 *
 * Always serialize the result via `serializeJsonLd` to avoid `</script>`
 * injection if a string field contains it.
 */
export interface JsonLdInput {
    tenant: TenantContext;
    locale: string;
    page: Page | null;
    canonicalUrl: string | null;
    imageUrl: string | null;
    /**
     * The schema.org types the site's level allows
     * (`experiments.jsonld_types`): a node of another type is left out.
     * Absent, every node is kept. The nodes the API composed itself
     * (`page.structured_data`) are its own decision and always printed.
     */
    allowedTypes?: readonly string[] | null;
}

export function buildJsonLd(input: JsonLdInput): Record<string, unknown> | null {
    const { tenant, locale, page, canonicalUrl, imageUrl } = input;
    const homepage = siteUrl(tenant, locale);
    const websiteId = homepage ? `${homepage}#website` : `${tenant.website.hostname}#website`;

    const graph: Record<string, unknown>[] = [
        {
            '@type': 'WebSite',
            '@id': websiteId,
            name: tenant.website.name,
            url: homepage ?? undefined,
            inLanguage: locale,
        },
    ];

    const t = page?.translation;
    if (page && t) {
        // E-E-A-T author signal — Person entity per byline author
        // with `sameAs` pointing at any external profiles the CMS
        // has on file. Single author rendered as object; multiple
        // as an array (schema.org accepts both shapes).
        const authors = resolveAuthorsForJsonLd(page, tenant, locale);

        graph.push({
            '@type': 'Article',
            '@id': canonicalUrl ? `${canonicalUrl}#article` : undefined,
            headline: t.title,
            description: t.meta_description ?? t.snippet ?? undefined,
            image: imageUrl ?? undefined,
            url: canonicalUrl ?? undefined,
            datePublished: t.published_at ?? undefined,
            // The page's last edit, as the visible "Mis à jour le" line
            // reads it: publication repeated here, a page redrafted
            // never told search engines it had changed.
            dateModified: page.updated_at ?? page.published_at ?? t.published_at ?? undefined,
            inLanguage: locale,
            isPartOf: { '@id': websiteId },
            about: aboutNode(page),
            author: authors.length === 0
                ? undefined
                : (authors.length === 1 ? authors[0] : authors),
        });
    }

    const breadcrumb = page?.nav?.breadcrumb ?? [];
    if (page && t && breadcrumb.length > 0) {
        const itemListElement: Record<string, unknown>[] = [
            {
                '@type': 'ListItem',
                position: 1,
                name: tenant.website.name,
                item: homepage ?? undefined,
            },
        ];

        for (const node of breadcrumb) {
            const href = pageUrl(tenant, locale, node.slug);
            // Skip ancestor nodes that resolve to no URL — Google's
            // BreadcrumbList rich result drops entries without `item`
            // anyway, and including them only fragments the displayed
            // crumb path in the SERP. Container/hub pages without a
            // translation (CMS data state) are the typical cause.
            if (!href) {
                continue;
            }
            itemListElement.push({
                '@type': 'ListItem',
                position: itemListElement.length + 1,
                name: node.title,
                item: href,
            });
        }

        itemListElement.push({
            '@type': 'ListItem',
            position: itemListElement.length + 1,
            name: t.title,
            item: canonicalUrl ?? undefined,
        });

        graph.push({
            '@type': 'BreadcrumbList',
            itemListElement,
        });
    }

    if (page?.sourceable?.type === 'place') {
        const place = page.sourceable;
        const node: Record<string, unknown> = {
            '@type': 'TouristAttraction',
            name: place.name,
        };
        if (place.country_code) {
            node.address = { '@type': 'PostalAddress', addressCountry: place.country_code };
        }
        if (place.coordinates) {
            node.geo = {
                '@type': 'GeoCoordinates',
                latitude: place.coordinates.lat,
                longitude: place.coordinates.lon,
            };
        }
        if (place.cover_image) {
            node.image = place.cover_image;
        }
        graph.push(node);
    } else if (page?.sourceable?.type === 'destination') {
        const dest = page.sourceable;
        const node: Record<string, unknown> = {
            '@type': 'TouristDestination',
            name: dest.name,
        };
        if (dest.country?.name) {
            node.containedInPlace = { '@type': 'Country', name: dest.country.name };
        }
        if (dest.coordinates) {
            node.geo = {
                '@type': 'GeoCoordinates',
                latitude: dest.coordinates.lat,
                longitude: dest.coordinates.lon,
            };
        }
        if (dest.cover_image) {
            node.image = dest.cover_image;
        }
        graph.push(node);
    }

    const allowed = input.allowedTypes ?? null;
    const ownNodes = allowed === null
        ? graph
        : graph.filter((node) => allowed.includes(String(node['@type'])));

    // Nodes the API composed (prices, offer counts): printed verbatim,
    // the front decides nothing about a product.
    const nodes = [...ownNodes, ...(page?.structured_data ?? [])];
    if (nodes.length === 0) {
        return null;
    }

    return {
        '@context': 'https://schema.org',
        '@graph': nodes,
    };
}

/**
 * What the article is about: the place or destination the page is
 * attached to, named inside the Article rather than as a node of its
 * own. A page comparing tickets for a venue is not the venue's record;
 * it is an article whose subject is that venue. The venue's own site
 * and its Wikidata entry tell which venue, when the API has them.
 */
function aboutNode(page: Page): Record<string, unknown> | undefined {
    const subject = page.sourceable;
    if (subject?.type === 'place') {
        return {
            '@type': 'TouristAttraction',
            name: subject.name,
            url: subject.website ?? undefined,
            sameAs: subject.same_as && subject.same_as.length > 0 ? subject.same_as : undefined,
        };
    }
    if (subject?.type === 'destination') {
        return { '@type': 'TouristDestination', name: subject.name };
    }

    return undefined;
}

/**
 * Serialize a JSON-LD object for embedding in a `<script type="…ld+json">`
 * tag. Escapes `<` to `<` so a stray `</script>` inside a string
 * field can't break out of the tag.
 */
export function serializeJsonLd(obj: unknown): string {
    return JSON.stringify(obj).replace(/</g, '\\u003c');
}

/**
 * Theme-specific additions to the shared SEO head. Each theme wraps
 * `SeoCore` and passes its own `extras` so the rendered <head> can
 * leak signatures characteristic of the engine the theme mimics
 * (WordPress generator + pingback, Drupal capital-G Generator, etc.).
 */
export interface SeoExtras {
    /** Extra <meta> tags rendered after the standard set. */
    extraMeta?: Array<{ name?: string; property?: string; content: string }>;
    /** Extra <link> tags rendered alongside canonical/alternates. */
    extraLinks?: Array<{ rel: string; href: string; type?: string; title?: string }>;
}

/** The directive the large image previews of Discover depend on. */
export const LARGE_IMAGE_PREVIEW = 'max-image-preview:large';

export function isRobotsMeta(meta: { name?: string }): boolean {
    return (meta.name ?? '').trim().toLowerCase() === 'robots';
}

/**
 * The page's single robots meta. A noindex page says only that, and a
 * theme's own robots line (the one a Yoast install prints) never rides
 * along to contradict it. An indexable page always allows the large
 * image preview: it keeps the theme's line when that line carries the
 * directive, and gets the bare directive otherwise.
 */
export function resolveRobotsContent(isNoindex: boolean, extras?: SeoExtras): string {
    if (isNoindex) {
        return 'noindex, follow';
    }
    const themeLine = extras?.extraMeta?.find(isRobotsMeta)?.content ?? '';

    return themeLine.toLowerCase().includes(LARGE_IMAGE_PREVIEW) ? themeLine : LARGE_IMAGE_PREVIEW;
}

/**
 * Build Person nodes for the JSON-LD Article.author field. Picks
 * the active locale's translation for each byline author and
 * derives `sameAs` from `external_url` + `twitter_handle`. Author
 * profile URL points at the locale-specific author page —
 * `/{locale}/auteurs/{slug}` in FR, `/{locale}/authors/{slug}` in
 * EN, etc., via `authorUrl()`. Keeps the schema E-E-A-T signal
 * coherent with the rendered URL on each site.
 *
 * Returns an empty array when the page has no byline — the caller
 * omits the `author` field entirely from the schema.
 */
function resolveAuthorsForJsonLd(
    page: Page,
    tenant: TenantContext,
    locale: string,
): Record<string, unknown>[] {
    const authors = page.authors ?? [];
    if (authors.length === 0) {
        return [];
    }

    const homepage = siteUrl(tenant, locale);
    const localeRow = tenant.locales.find((l) => l.locale === locale);
    const route = useRoutes(localeRow);
    const nodes: Record<string, unknown>[] = [];
    for (const author of authors) {
        const direct = author.translations?.[locale];
        const base = locale.toLowerCase().split('-')[0];
        const fallback = author.translations?.[base];
        const t = direct ?? fallback ?? Object.values(author.translations ?? {})[0];
        if (!t) {
            continue;
        }

        const sameAs: string[] = [];
        if (author.external_url) {
            sameAs.push(author.external_url);
        }
        if (author.twitter_handle) {
            sameAs.push(`https://twitter.com/${author.twitter_handle.replace(/^@/, '')}`);
        }

        nodes.push({
            '@type': 'Person',
            name: t.name,
            url: homepage
                ? `${homepage.replace(/\/+$/, '').replace(`/${locale}`, '')}${route('author', { slug: author.slug })}`
                : undefined,
            image: author.photo_url ?? undefined,
            jobTitle: t.title ?? undefined,
            sameAs: sameAs.length > 0 ? sameAs : undefined,
        });
    }

    return nodes;
}

/** Convenience re-export for consumer types. */
export type { Page, TenantResolution, WebsiteLocale };
export type { TenantContext };
