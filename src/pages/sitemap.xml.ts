/**
 * `/sitemap.xml` — sitemap index. Enumerates every per-(kind, locale)
 * sub-sitemap for the current tenant. A file of the static tree in a
 * public build, rendered on request in `astro dev` and in a preview
 * build — see `src/lib/sitemap.ts`.
 */
import type { APIRoute } from 'astro';
import { getAntiFootprint } from '../lib/anti-footprint/registry';
import { fetchAndGroupUrls, publicOrigin, renderSitemapIndex, xmlResponse } from '../lib/sitemap';

export const prerender = true;

export const GET: APIRoute = async ({ locals, url, isPrerendered }) => {
    const tenant = locals.tenant;
    if (!tenant) {
        return new Response('Not found', { status: 404 });
    }

    const groups = await fetchAndGroupUrls(tenant.website.hostname);
    const baseUrl = publicOrigin(tenant, url, isPrerendered === true);
    const { xslHref, generatorComment } = getAntiFootprint(tenant.website.template).sitemap;

    return xmlResponse(renderSitemapIndex(groups, baseUrl, { xslHref, generatorComment }));
};
