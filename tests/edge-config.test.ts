/**
 * What a build leaves for an edge deployment (lib/edge-config.ts): the
 * worker's configuration, and the record that says whether the tree is
 * the whole website. The deployer refuses a tree that does not say so,
 * because an edge deployment is a full snapshot.
 *
 * Run: `npm test`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { AFFILIATE_PROXY_PREFIXES } from '../src/lib/affiliate-prefixes.ts';
import { matchAffiliateClickPath } from '../src/lib/affiliate-redirect.ts';
import { CONTACT_FORM_PATHS, matchContactPath } from '../src/lib/contact-paths.ts';
import { buildScope, readBuildScope, recordBuildScope } from '../src/lib/build-routes.ts';
import { edgeSnapshot, edgeWorkerConfig, workerFirstPatterns } from '../src/lib/edge-config.ts';
import { NEWSLETTER_PATHS, matchNewsletterPath } from '../src/lib/newsletter-paths.ts';

/** Cloudflare's own matching of one `run_worker_first` pattern: `*` is any run of characters. */
function patternMatches(pattern: string, pathname: string): boolean {
    const source = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${source}$`).test(pathname);
}

function reachesWorkerFirst(pathname: string): boolean {
    return workerFirstPatterns().some((pattern) => patternMatches(pattern, pathname));
}

test('workerFirstPatterns: every path the worker answers reaches it before any file', () => {
    for (const prefix of AFFILIATE_PROXY_PREFIXES) {
        assert.ok(matchAffiliateClickPath(`/${prefix}/abc123`));
        assert.ok(reachesWorkerFirst(`/${prefix}/abc123`), `/${prefix}/abc123`);
    }
    for (const path of CONTACT_FORM_PATHS) {
        assert.ok(matchContactPath(`/${path}`));
        assert.ok(reachesWorkerFirst(`/${path}`), `/${path}`);
    }
    for (const path of NEWSLETTER_PATHS) {
        assert.ok(matchNewsletterPath(`/${path}`));
        assert.ok(reachesWorkerFirst(`/${path}`), `/${path}`);
    }
});

test('workerFirstPatterns: pages, sitemaps, robots.txt and the link maps stay plain files', () => {
    for (const pathname of ['/', '/fr/colisee', '/robots.txt', '/sitemap.xml', '/sitemap-page-fr.xml', '/_data/links.json', '/_astro/app.js', '/contact']) {
        assert.equal(reachesWorkerFirst(pathname), false, pathname);
    }
});

test('workerFirstPatterns: whatever the Node middleware answers reaches the worker, trailing slash included', () => {
    const answeredByMiddleware = (pathname: string): boolean =>
        matchAffiliateClickPath(pathname) !== null || matchContactPath(pathname) || matchNewsletterPath(pathname);

    const paths: string[] = ['/', '/fr/', '/fr/colisee', '/fr/colisee/', '/contact', '/contact/', '/robots.txt', '/sitemap.xml', '/_data/links.json', '/view', '/view/'];
    for (const prefix of AFFILIATE_PROXY_PREFIXES) {
        paths.push(`/${prefix}/abc123`, `/${prefix}/abc123/`);
    }
    for (const path of [...CONTACT_FORM_PATHS, ...NEWSLETTER_PATHS]) {
        paths.push(`/${path}`, `/${path}/`, `/${path}x`, `/fr/${path}`, `/${path}/more`);
    }

    for (const pathname of paths) {
        if (answeredByMiddleware(pathname)) {
            assert.ok(reachesWorkerFirst(pathname), `${pathname} is answered by the middleware and must reach the worker`);
        }
    }
    // The other way round, outside the redirect prefixes (whose
    // wildcard is wider than the matcher on purpose: the worker hands
    // back what it does not answer), the two agree exactly.
    for (const pathname of paths.filter((candidate) => !AFFILIATE_PROXY_PREFIXES.some((prefix) => candidate.startsWith(`/${prefix}/`)))) {
        assert.equal(reachesWorkerFirst(pathname), answeredByMiddleware(pathname), pathname);
    }
});

test('workerFirstPatterns: stays within the provider limit of 100 entries, with no duplicate', () => {
    const patterns = workerFirstPatterns();
    assert.ok(patterns.length <= 100);
    assert.equal(new Set(patterns).size, patterns.length);
});

test('edgeWorkerConfig: the website answers on its hostname only, and nothing secret is written', () => {
    const config = edgeWorkerConfig({
        hostname: 'site-a.example',
        main: '../../../src/edge/worker.ts',
        assetsDirectory: '../client',
    }) as {
        main: string;
        workers_dev: boolean;
        preview_urls: boolean;
        routes: unknown[];
        compatibility_flags: string[];
        assets: { directory: string; binding: string; not_found_handling: string; run_worker_first: string[] };
        vars: Record<string, string>;
    };

    assert.equal(config.main, '../../../src/edge/worker.ts');
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.deepEqual(config.routes, [{ pattern: 'site-a.example', custom_domain: true }]);
    assert.ok(config.compatibility_flags.includes('nodejs_compat'), 'run-time settings are read from process.env');
    assert.deepEqual(config.assets, {
        directory: '../client',
        binding: 'ASSETS',
        not_found_handling: '404-page',
        run_worker_first: workerFirstPatterns(),
    });

    // The events address, the form secret and the account are the
    // deployer's to give at deployment time: never in this file.
    assert.deepEqual(Object.keys(config.vars), ['TRUSTED_CLIENT_IP_HEADER']);
    const written = JSON.stringify(config);
    for (const forbidden of ['FOUNDRY_EVENTS_URL', 'FOUNDRY_CONTACT_SECRET', 'FOUNDRY_API_URL', 'account_id']) {
        assert.equal(written.includes(forbidden), false, forbidden);
    }
});

const FILES = { count: 2, digest: 'abc' };

test('edgeSnapshot: a build that filtered nothing is the whole website', () => {
    const snapshot = edgeSnapshot('Site-A.example', buildScope([], []), FILES, new Date('2026-12-19T10:00:00Z'));

    assert.deepEqual(snapshot, {
        hostname: 'site-a.example',
        complete: true,
        filters: [],
        files: FILES,
        built_at: '2026-12-19T10:00:00.000Z',
    });
});

test('edgeSnapshot: a surgical build is a partial tree and says which filter made it so', () => {
    const byRefs = edgeSnapshot('site-a.example', buildScope(['page:185'], []), FILES);
    assert.equal(byRefs.complete, false);
    assert.deepEqual(byRefs.filters, ['refs: page:185']);

    const byGlob = edgeSnapshot('site-a.example', buildScope([], ['*/rome/*']), FILES);
    assert.equal(byGlob.complete, false);
    assert.deepEqual(byGlob.filters, ['paths glob: */rome/*']);
});

test('edgeSnapshot: completeness follows the record of the build, whatever the process environment says', () => {
    // The defect this guards: the filter reached the build through a
    // Vite mode file, so the environment of the post-build script is
    // clean while the tree holds a few pages only.
    const saved = { refs: process.env.WEBSITE_BUILD_REFS, glob: process.env.WEBSITE_BUILD_PATHS_GLOB };
    delete process.env.WEBSITE_BUILD_REFS;
    delete process.env.WEBSITE_BUILD_PATHS_GLOB;
    try {
        assert.equal(edgeSnapshot('site-a.example', buildScope(['page:185'], []), FILES).complete, false);
        // And the other way round: a variable set for nothing does not unmake a whole tree.
        process.env.WEBSITE_BUILD_REFS = 'page:1';
        assert.equal(edgeSnapshot('site-a.example', buildScope([], []), FILES).complete, true);
    } finally {
        if (saved.refs === undefined) { delete process.env.WEBSITE_BUILD_REFS; } else { process.env.WEBSITE_BUILD_REFS = saved.refs; }
        if (saved.glob === undefined) { delete process.env.WEBSITE_BUILD_PATHS_GLOB; } else { process.env.WEBSITE_BUILD_PATHS_GLOB = saved.glob; }
    }
});

test('edgeSnapshot: a build that recorded no scope is never read as complete', () => {
    const snapshot = edgeSnapshot('site-a.example', null, FILES);

    assert.equal(snapshot.complete, false);
    assert.equal(snapshot.filters.length, 1);
});

test('build scope: written by the build, read back by the post-build step', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-'));
    try {
        assert.equal(readBuildScope(root), null, 'no record');
        recordBuildScope(root, buildScope(['page:185'], []));
        assert.deepEqual(readBuildScope(root), { filtered: true, refs: ['page:185'], pathsGlob: [] });
        fs.writeFileSync(path.join(root, 'build-scope.json'), '{"filtered":"no"}');
        assert.equal(readBuildScope(root), null, 'a record that cannot be read is no record');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('the page route records the scope from the filters it applies, and the edge step reads that record only', () => {
    const route = fs.readFileSync(new URL('../src/pages/[...path].astro', import.meta.url), 'utf-8');
    assert.match(route, /fetchSitemapUrls\(hostname, \{ refs, pathsGlob \}\)/);
    assert.match(route, /buildScope\(refs, pathsGlob\)/);
    assert.match(route, /recordBuildScope\(/);

    const step = fs.readFileSync(new URL('../scripts/write-edge-config.ts', import.meta.url), 'utf-8');
    assert.match(step, /readBuildScope\(buildRoot\)/);
    assert.doesNotMatch(step, /WEBSITE_BUILD_REFS|WEBSITE_BUILD_PATHS_GLOB/);
});
