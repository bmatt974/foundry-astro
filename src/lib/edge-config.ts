/**
 * What a build leaves for an edge deployment of its hostname, next to
 * the static tree (`dist/<hostname>/edge/`, outside the served
 * `client/` directory):
 *
 *   wrangler.json   the deployment's configuration: the worker
 *                   (`src/edge/worker.ts`), the static tree, and the
 *                   paths that reach the worker before any file.
 *   snapshot.json   what the tree is: which hostname, and whether it
 *                   is the WHOLE website.
 *
 * An edge deployment is a full snapshot: what is not in the tree is
 * not served any more. A tree built with a filter (surgical
 * regeneration) holds a few pages only and must never be deployed as
 * it is; `snapshot.json` is how the deployer knows, and it refuses a
 * tree that does not say `complete`.
 *
 * Nothing here is a secret and nothing here names an account: the
 * worker's name, the account, the events address and the form secret
 * are given by the deployer at deployment time.
 *
 * Dependency-free on purpose: unit-tested under plain `node --test`.
 */
import { affiliateRouteIncludes } from './affiliate-prefixes.ts';
import { contactRouteIncludes } from './contact-paths.ts';
import { newsletterRouteIncludes } from './newsletter-paths.ts';
import { PUBLISHED_DATA_DIR } from './published-data.ts';

export const EDGE_DIR = 'edge';
export const EDGE_CONFIG_FILE = 'wrangler.json';
export const EDGE_SNAPSHOT_FILE = 'snapshot.json';

/**
 * The runtime behaviour the worker was proven on. Raising it is a
 * change to test under `wrangler dev`, not a routine bump.
 */
export const EDGE_COMPATIBILITY_DATE = '2026-04-15';

/** The name a local run goes by. A deployment always gets its own from the deployer. */
export const LOCAL_WORKER_NAME = 'local-preview';

/**
 * The paths that reach the worker before any file: derived from the
 * very modules the worker matches against, so the routing table cannot
 * drift from the router. Every other path is a static file, served
 * without running the worker.
 */
export function workerFirstPatterns(): string[] {
    return [...affiliateRouteIncludes(), ...contactRouteIncludes(), ...newsletterRouteIncludes()];
}

export interface EdgeConfigInput {
    /** The hostname the tree was built for: the deployment answers on it. */
    hostname: string;
    /** Path of the worker's entry, relative to the configuration file. */
    main: string;
    /** Path of the static tree, relative to the configuration file. */
    assetsDirectory: string;
}

export function edgeWorkerConfig(input: EdgeConfigInput): Record<string, unknown> {
    return {
        name: LOCAL_WORKER_NAME,
        main: input.main,
        compatibility_date: EDGE_COMPATIBILITY_DATE,
        // `process.env` filled from the deployment's variables and
        // secrets: how the run-time settings reach the modules.
        compatibility_flags: ['nodejs_compat'],
        // The website answers on its own hostname and nowhere else:
        // no address of the provider's, which would show the name.
        workers_dev: false,
        preview_urls: false,
        routes: [{ pattern: input.hostname, custom_domain: true }],
        assets: {
            directory: input.assetsDirectory,
            binding: 'ASSETS',
            not_found_handling: '404-page',
            run_worker_first: workerFirstPatterns(),
        },
        vars: {
            // The one address a rate limit may rely on (lib/client-address.ts).
            TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip',
        },
    };
}

/** What the build recorded about its own scope (`lib/build-routes.ts`). */
export interface SnapshotScope {
    filtered: boolean;
    refs: string[];
    pathsGlob: string[];
}

export interface EdgeSnapshot {
    hostname: string;
    /** True when the tree holds the whole website: the build said it filtered nothing. */
    complete: boolean;
    /** The filters the build applied, empty when complete. */
    filters: string[];
    /**
     * What the tree held when it was built, so the deployer can hold
     * the kept tree against it before shipping it again: a pruned tree
     * would take its missing pages offline.
     */
    files: { count: number; digest: string };
    built_at: string;
}

/**
 * The top-level folder the deployer itself writes into after the
 * build (the link and search maps): left out of the file record on
 * both sides (`lib/tree-record.ts`).
 */
export const EDGE_PLACED_DIR = PUBLISHED_DATA_DIR;

/**
 * `scope` is what the build recorded when it listed its pages; null
 * when it recorded nothing, which is never read as "complete".
 */
export function edgeSnapshot(hostname: string, scope: SnapshotScope | null, files: EdgeSnapshot['files'], now: Date = new Date()): EdgeSnapshot {
    const filters = scope === null
        ? ['no scope recorded by the build']
        : [
            ...(scope.refs.length > 0 ? [`refs: ${scope.refs.join(',')}`] : []),
            ...(scope.pathsGlob.length > 0 ? [`paths glob: ${scope.pathsGlob.join(',')}`] : []),
            ...(scope.filtered && scope.refs.length === 0 && scope.pathsGlob.length === 0 ? ['filtered'] : []),
        ];

    return {
        hostname: hostname.toLowerCase(),
        complete: filters.length === 0,
        filters,
        files,
        built_at: now.toISOString(),
    };
}
