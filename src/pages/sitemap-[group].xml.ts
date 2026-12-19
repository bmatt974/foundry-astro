/**
 * `/sitemap-<slug>.xml` — one urlset per (kind, locale[, chunk]).
 *
 * `params.group` is the slug fragment between `sitemap-` and `.xml`,
 * e.g. `page-en`, `page-en-2`, `author-fr`. We look it up by exact
 * match against {@link fetchAndGroupUrls} output rather than parsing
 * the slug ourselves — that keeps slug construction in one place
 * (the lib) and rejects bogus inputs naturally.
 */
import type { APIRoute } from 'astro';
import { getAntiFootprint } from '../lib/anti-footprint/registry';
import { fetchAndGroupUrls, publicOrigin, renderUrlset, xmlResponse } from '../lib/sitemap';

export const prerender = true;

/**
 * One file per group of the hostname being built. The feed is asked
 * unfiltered: a surgical build still writes the whole website's
 * sitemaps.
 */
export async function getStaticPaths() {
    const hostname = import.meta.env.WEBSITE_BUILD_HOSTNAME;
    if (!hostname) {
        return [];
    }

    return (await fetchAndGroupUrls(hostname)).map((group) => ({ params: { group: group.slug } }));
}

export const GET: APIRoute = async ({ locals, params, url, isPrerendered }) => {
    const tenant = locals.tenant;
    if (!tenant) {
        return new Response('Not found', { status: 404 });
    }

    const slug = params.group;
    if (!slug) {
        return new Response('Not found', { status: 404 });
    }

    const groups = await fetchAndGroupUrls(tenant.website.hostname);
    const match = groups.find((g) => g.slug === slug);
    if (!match) {
        return new Response('Not found', { status: 404 });
    }

    const baseUrl = publicOrigin(tenant, url, isPrerendered === true);
    const { xslHref, generatorComment } = getAntiFootprint(tenant.website.template).sitemap;

    return xmlResponse(renderUrlset(match.urls, baseUrl, { xslHref, generatorComment }));
};
