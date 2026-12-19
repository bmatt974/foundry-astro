/**
 * Single source of truth for the affiliate proxy path prefixes.
 *
 * Two consumers, one list:
 *   - `src/lib/affiliate-redirect.ts` matches incoming URLs against it
 *     in the middleware dispatcher;
 *   - `lib/edge-config.ts` derives an edge deployment's worker-first
 *     patterns from it, so the worker only ever runs on these paths.
 *
 * Keeping both behind one module means adding a localised prefix
 * (`voir`, `infos`, `visite`, …) is a one-line change that cannot
 * desynchronise the router from the CDN routing table.
 *
 * MUST stay dependency-free: the post-build scripts import it outside
 * the Vite pipeline, and the edge worker bundles it.
 *
 * Each value is one of the CMS `LinkProxyPath` options picked per
 * website — the redirector accepts ANY of them so a site whose
 * `link_proxy_path` changed mid-deploy keeps resolving clicks from
 * cached pages carrying the old prefix.
 */

export const AFFILIATE_PROXY_PREFIXES = [
    'view',
    'details',
    'info',
    'visit',
    'out',
    'go',
] as const;

export type AffiliateProxyPrefix = (typeof AFFILIATE_PROXY_PREFIXES)[number];

export function isAffiliateProxyPrefix(segment: string): boolean {
    return (AFFILIATE_PROXY_PREFIXES as readonly string[]).includes(segment);
}

/**
 * The patterns that send these paths to the worker of an edge deployment —
 * `['/view/*', '/details/*', …]`. Everything outside these patterns
 * is served as pure static from the edge without invoking the worker.
 */
export function affiliateRouteIncludes(): string[] {
    return AFFILIATE_PROXY_PREFIXES.map((prefix) => `/${prefix}/*`);
}
