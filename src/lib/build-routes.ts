/**
 * The routes a build was asked to write, as the CMS listed them: the
 * build's `getStaticPaths` records its own route list here, and the
 * head guard reads it back. That list is what tells the guard which
 * files must exist, which are redirects, and which the CMS wants
 * indexed. Without it the guard has nothing to hold the output
 * against, and refuses.
 *
 * The record sits next to the build, outside the served `client/`
 * directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalisePagePath } from './head-payload.ts';

export interface BuildRoute {
    /** Hostname the CMS serves the route on (a locale may have its own). */
    hostname: string;
    /** Normalised page path, e.g. `/fr/colisee`. */
    path: string;
    kind: 'page' | 'author' | 'landing' | 'redirect';
    /** The CMS wants the route in the index (always false for a redirect). */
    indexable: boolean;
}

export const BUILD_ROUTES_FILE = 'build-routes.json';

interface FeedEntry {
    path: string;
    kind: string;
    locale?: string;
    indexable?: boolean;
}

/**
 * The sitemap-urls feed as build routes: a page is indexable unless
 * the feed says otherwise. `hostnameOf` gives the hostname a locale is
 * served on, since the feed names the locale and not the host.
 */
export function toBuildRoutes(urls: FeedEntry[], hostnameOf: (locale: string | undefined) => string): BuildRoute[] {
    return urls.map((url) => ({
        hostname: hostnameOf(url.locale).toLowerCase(),
        path: normalisePagePath(url.path),
        kind: url.kind as BuildRoute['kind'],
        indexable: url.kind !== 'redirect' && url.indexable !== false,
    }));
}

export function recordBuildRoutes(buildRoot: string, routes: BuildRoute[]): void {
    fs.mkdirSync(buildRoot, { recursive: true });
    fs.writeFileSync(path.join(buildRoot, BUILD_ROUTES_FILE), JSON.stringify(routes));
}

/** The recorded routes; null when the build left no record. */
export function readBuildRoutes(buildRoot: string): BuildRoute[] | null {
    try {
        return JSON.parse(fs.readFileSync(path.join(buildRoot, BUILD_ROUTES_FILE), 'utf-8')) as BuildRoute[];
    } catch {
        return null;
    }
}

/** A route is one hostname AND one path: `/` exists once per hostname. */
export function routeKey(hostname: string, pagePath: string): string {
    return `${hostname.toLowerCase()}|${pagePath}`;
}

/**
 * Routes by {@link routeKey}. Two rows for the same key must agree:
 * when they differ on kind or indexability the CMS contradicts itself
 * about one address, and each such address is returned in `conflicts`.
 */
export function indexBuildRoutes(routes: BuildRoute[]): { byKey: Map<string, BuildRoute>; conflicts: string[] } {
    const byKey = new Map<string, BuildRoute>();
    const conflicts = new Set<string>();
    for (const route of routes) {
        const key = routeKey(route.hostname, route.path);
        const known = byKey.get(key);
        if (known === undefined) {
            byKey.set(key, route);
        } else if (known.indexable !== route.indexable || known.kind !== route.kind) {
            conflicts.add(`${route.hostname}${route.path}`);
        }
    }

    return { byKey, conflicts: [...conflicts] };
}
