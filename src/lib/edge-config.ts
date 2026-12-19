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
 * Free of Astro imports on purpose: unit-tested under plain `node --test`.
 */
import { affiliateRouteIncludes } from './affiliate-prefixes.ts';
import type { FormDialect } from './forms/dialect.ts';
import { formDialectOf } from './forms/registry.ts';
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

/** What the provider accepts in `run_worker_first`. */
const MAX_PATTERNS = 100;
const MAX_PATTERN_CHARS = 100;

/**
 * The addresses that reach the worker before any file: derived from
 * the very modules the worker matches against, so the routing table
 * cannot drift from the router. With such a list, every other path is
 * answered by the static files, found or not, and costs no request of
 * the account's quota.
 *
 * A form that posts to the page it is on needs that page listed: the
 * static files answer 405 to a POST on a file, and the worker is never
 * asked. Each listed page costs one worker request per VIEW too.
 *
 * Throws when the list does not fit what the provider accepts. It
 * never widens to every page: that would put the whole website,
 * robots.txt and sitemaps included, on the daily quota.
 *
 * @param formActions  what the forms of the tree post to, repeats included: an
 *                     address of the theme's own, or the page a form is on
 */
export function workerFirstPatterns(template: string | null, formActions: string[] = []): string[] {
    const dialect = formDialectOf(template);
    const own = [dialect.contact.path, dialect.newsletter.path].filter((path) => path !== null);
    const actions = postsToItsPage(dialect) ? formActions.map((path) => path.replace(/(.)\/$/, '$1')) : [];
    const pages = [...new Set(actions)].filter((path) => !own.includes(path));
    const forms = [...own, ...pages]
        .flatMap((path) => (path === '/' ? ['/'] : [path, `${path}/`]));
    const patterns = [...affiliateRouteIncludes(), ...newsletterRouteIncludes(), ...forms];

    const tooLong = patterns.find((pattern) => pattern.length > MAX_PATTERN_CHARS);
    if (tooLong !== undefined) {
        throw new Error(`The address of a form is longer than the ${MAX_PATTERN_CHARS} characters a worker rule may have: ${tooLong}`);
    }
    if (patterns.length > MAX_PATTERNS) {
        throw new Error(`${pages.length} pages carry a form that posts to its own page: ${patterns.length} worker rules, ${MAX_PATTERNS} at most.`);
    }

    return patterns;
}

function postsToItsPage(dialect: FormDialect): boolean {
    return dialect.contact.path === null || dialect.newsletter.path === null;
}

/** The addresses the POST forms of a built page post to. */
export function formActionsIn(html: string): string[] {
    return (html.match(/<form\b[^>]*>/g) ?? [])
        .filter((tag) => /\smethod="post"/i.test(tag))
        .flatMap((tag) => /\saction="(\/[^"?#]*)/.exec(tag)?.[1] ?? []);
}

export interface EdgeConfigInput {
    /** The hostname the tree was built for: the deployment answers on it. */
    hostname: string;
    /** Path of the worker's entry, relative to the configuration file. */
    main: string;
    /** Path of the static tree, relative to the configuration file. */
    assetsDirectory: string;
    /** The theme the tree was built with. */
    template: string | null;
    /** Addresses the forms of the tree post to ({@link formActionsIn}). */
    formPages: string[];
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
            run_worker_first: workerFirstPatterns(input.template, input.formPages),
        },
        vars: {
            // The one address a rate limit may rely on (lib/client-address.ts).
            TRUSTED_CLIENT_IP_HEADER: 'cf-connecting-ip',
            // How the worker reads the forms these pages carry (lib/forms/registry.ts).
            WEBSITE_TEMPLATE: input.template ?? '',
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
