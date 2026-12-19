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
import { buildScope, readBuildScope, readBuildTemplate, recordBuildScope, recordBuildTemplate } from '../src/lib/build-routes.ts';
import { postedForm } from './support/posted-form.ts';
import { edgeSnapshot, edgeWorkerConfig, formActionsIn, workerFirstPatterns } from '../src/lib/edge-config.ts';
import { NEWSLETTER_PATHS, matchNewsletterPath } from '../src/lib/newsletter-paths.ts';

const FORM_ENDPOINTS: Record<string, string[]> = {
    basic: ['/api/contact', '/api/subscribe'],
    'wp-classic': ['/wp-json/contact-form-7/v1/contact-forms/5/feedback', '/wp-admin/admin-post.php'],
    'bootstrap-classic': ['/forms/contact.php', '/forms/newsletter.php'],
    // Its contact form posts to the page it is on.
    'drupal-bartik': ['/fr/contact', '/', '/newsletter/subscriptions'],
};

/** Cloudflare's own matching of one `run_worker_first` pattern: `*` is any run of characters. */
function patternMatches(pattern: string, pathname: string): boolean {
    const source = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${source}$`).test(pathname);
}

function reachesWorkerFirst(pathname: string, template = 'basic', formPages = ['/fr/contact', '/']): boolean {
    const patterns = workerFirstPatterns(template, formPages);
    const matches = (pattern: string): boolean => patternMatches(pattern, pathname);

    return patterns.some((pattern) => !pattern.startsWith('!') && matches(pattern))
        && !patterns.some((pattern) => pattern.startsWith('!') && matches(pattern.slice(1)));
}

test('workerFirstPatterns: every path the worker answers reaches it before any file', () => {
    for (const prefix of AFFILIATE_PROXY_PREFIXES) {
        assert.ok(matchAffiliateClickPath(`/${prefix}/abc123`));
        assert.ok(reachesWorkerFirst(`/${prefix}/abc123`), `/${prefix}/abc123`);
    }
    for (const [template, endpoints] of Object.entries(FORM_ENDPOINTS)) {
        for (const pathname of endpoints) {
            assert.ok(reachesWorkerFirst(pathname, template), `${template} ${pathname}`);
            assert.ok(reachesWorkerFirst(pathname.replace(/\/?$/, '/'), template), `${template} ${pathname}/`);
        }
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
        matchAffiliateClickPath(pathname) !== null || FORM_ENDPOINTS.basic.includes(pathname.replace(/(.)\/$/, '$1')) || matchNewsletterPath(pathname);

    const paths: string[] = ['/', '/fr/', '/fr/colisee', '/fr/colisee/', '/contact', '/contact/', '/robots.txt', '/sitemap.xml', '/_data/links.json', '/view', '/view/'];
    for (const prefix of AFFILIATE_PROXY_PREFIXES) {
        paths.push(`/${prefix}/abc123`, `/${prefix}/abc123/`);
    }
    for (const path of [...FORM_ENDPOINTS.basic.map((endpoint) => endpoint.slice(1)), ...NEWSLETTER_PATHS]) {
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
    for (const template of Object.keys(FORM_ENDPOINTS)) {
        for (const pages of [0, 1, 20, 40]) {
            const patterns = workerFirstPatterns(template, Array.from({ length: pages }, (_, index) => `/fr/page-${index}`));
            assert.ok(patterns.length <= 100, `${template}, ${pages} pages`);
            assert.equal(new Set(patterns).size, patterns.length);
        }
    }
});

test('edgeWorkerConfig: the website answers on its hostname only, and nothing secret is written', () => {
    const config = edgeWorkerConfig({
        hostname: 'site-a.example',
        main: '../../../src/edge/worker.ts',
        assetsDirectory: '../client',
        template: 'wp-classic',
        formPages: [],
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
        run_worker_first: workerFirstPatterns('wp-classic'),
    });

    // The events address, the form secret and the account are the
    // deployer's to give at deployment time: never in this file.
    assert.deepEqual(Object.keys(config.vars), ['TRUSTED_CLIENT_IP_HEADER', 'WEBSITE_TEMPLATE']);
    assert.equal(config.vars.WEBSITE_TEMPLATE, 'wp-classic');
    const written = JSON.stringify(config);
    for (const forbidden of ['FOUNDRY_EVENTS_URL', 'FOUNDRY_CONTACT_SECRET', 'FOUNDRY_API_URL', 'account_id']) {
        assert.equal(written.includes(forbidden), false, forbidden);
    }
});

test('workerFirstPatterns: forms that post to their own page are listed; a list that does not fit is refused, never widened', () => {
    const many = Array.from({ length: 41 }, (_, index) => `/fr/page-${index}`);

    assert.equal(reachesWorkerFirst('/fr/colisee', 'drupal-bartik', ['/fr/contact']), false, 'a page without a form stays a file');
    assert.throws(() => workerFirstPatterns('drupal-bartik', many), /41 pages carry a form/);
    assert.throws(() => workerFirstPatterns('drupal-bartik', [`/fr/${'a'.repeat(120)}`]), /longer than the 100 characters/);
    assert.equal(reachesWorkerFirst('/fr/page-1', 'basic', many), false, 'a theme with endpoints needs no page');
    for (const template of Object.keys(FORM_ENDPOINTS)) {
        for (const pattern of workerFirstPatterns(template, many.slice(0, 40))) {
            assert.notEqual(pattern, '/*');
        }
    }
});

test('workerFirstPatterns: a newsletter block on every page costs one address, and no page view', () => {
    const { action } = postedForm('drupal-bartik', 'newsletter', { page: '/fr/colisee' });
    // What the built tree holds: the block at the foot of 500 pages, the contact form on one of them, in two languages.
    const actions = [...Array.from({ length: 500 }, () => action), '/fr/contact', '/en/contact'];

    assert.equal(reachesWorkerFirst(action, 'drupal-bartik', actions), true);
    assert.equal(reachesWorkerFirst('/fr/colisee', 'drupal-bartik', actions), false, 'a page that only carries the block stays a file');
    assert.equal(reachesWorkerFirst('/fr/contact', 'drupal-bartik', actions), true);
    assert.equal(workerFirstPatterns('drupal-bartik', actions).length, workerFirstPatterns('drupal-bartik').length + 4, 'two contact pages, two spellings each');

    const many = Array.from({ length: 60 }, (_, index) => `/fr/page-${index}`);
    assert.throws(() => workerFirstPatterns('drupal-bartik', [...actions, ...many, ...many]), /^Error: 62 pages carry a form/, 'each page counted once, the block not at all');
});

test('formActionsIn: the addresses the POST forms of a page post to', () => {
    assert.deepEqual(formActionsIn('<form action="/search" method="get"><form class="a" action="/fr/contact" method="post" id="x"><form method="post" action="https://elsewhere.example/">'), ['/fr/contact']);
    assert.deepEqual(formActionsIn('<p>no form</p>'), []);
});

test('build template: written by the build, read back by the post-build step', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'template-'));
    try {
        assert.equal(readBuildTemplate(root), null, 'no record');
        recordBuildTemplate(root, 'drupal-bartik');
        assert.deepEqual(readBuildTemplate(root), { template: 'drupal-bartik' });
        recordBuildTemplate(root, null);
        assert.deepEqual(readBuildTemplate(root), { template: null }, 'a website that names no theme is not a missing record');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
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
