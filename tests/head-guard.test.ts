/**
 * Locks the head guard: one passing page, then one failing page per
 * rule, each built from the passing one so a test names exactly the
 * tag it removes or breaks.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readBuildRoutes, recordBuildRoutes, toBuildRoutes, type BuildRoute } from '../src/lib/build-routes.ts';
import {
    REFUSE_WHEN_PAYLOAD_IS_EMPTY,
    absoluteHttpHost,
    checkHead,
    isRedirectStub,
    isVerificationFile,
    parseHead,
    type HeadExpectations,
    type HeadRule,
} from '../src/lib/head-guard.ts';
import {
    MAX_WARNING_SHARE,
    WHOLE_BUILD,
    checkBuildDirectory,
    formatBuildReport,
    type BuildExpectations,
    type BuildReport,
} from '../src/lib/head-guard-build.ts';
import { headPayloadOf, normalisePagePath, readHeadPayloads, recordHeadPayload } from '../src/lib/head-payload.ts';
import { childExitCode } from '../scripts/child-exit.mjs';

const TAGS = {
    description: '<meta name="description" content="Opening hours, prices and the best time to visit.">',
    robots: '<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">',
    canonical: '<link rel="canonical" href="https://example.test/colosseum">',
    ogTitle: '<meta property="og:title" content="Colosseum tickets &amp; prices">',
    ogDescription: '<meta property="og:description" content="Opening hours, prices and the best time to visit.">',
    ogUrl: '<meta property="og:url" content="https://example.test/colosseum">',
    ogImage: '<meta property="og:image" content="https://cdn.example.test/colosseum.jpg?w=1200&amp;h=-1">',
    favicon: '<link rel="icon" href="/favicon.ico">',
    feed: '<link rel="alternate" type="application/rss+xml" title="Feed" href="/feed.xml">',
};

type TagKey = keyof typeof TAGS;

const NOINDEX = '<meta name="robots" content="noindex, follow">';

function page(overrides: Partial<Record<TagKey, string>> = {}, extraHead = '', body = '<main><h1>Colosseum</h1></main>'): string {
    const tags = { ...TAGS, ...overrides };
    return `<!doctype html>
<html lang="en">
    <head>
        <meta charset="UTF-8">
        <title>Colosseum</title>
        <style>.a > .b { color: red }</style>
        ${Object.values(tags).join('\n        ')}
        ${extraHead}
        <script type="application/ld+json">{"@type":"Article","headline":"<meta property=\\"og:title\\">"}</script>
    </head>
    <body>${body}</body>
</html>`;
}

const STRICT: HeadExpectations = { indexable: true, hasFeed: true, hasFavicon: true, hostnames: ['example.test'] };

/** Rules that refuse the build for this page. */
function rules(html: string, expectations: Partial<HeadExpectations> = {}): HeadRule[] {
    return checkHead(html, { ...STRICT, ...expectations })
        .filter((violation) => violation.severity === 'refuse')
        .map((violation) => violation.rule);
}

/** Rules only reported for this page. */
function warnings(html: string, expectations: Partial<HeadExpectations> = {}): HeadRule[] {
    return checkHead(html, { ...STRICT, ...expectations })
        .filter((violation) => violation.severity === 'warn')
        .map((violation) => violation.rule);
}

function messages(html: string, expectations: Partial<HeadExpectations> = {}): string {
    return checkHead(html, { ...STRICT, ...expectations }).map((violation) => violation.message).join('\n');
}

test('a complete page passes every rule', () => {
    assert.deepEqual(checkHead(page(), STRICT), []);
});

test('attribute values are entity-decoded and may hold a ">"', () => {
    const parsed = parseHead(page({ ogTitle: '<meta property="og:title" content="A > B &amp; C">' }));
    const title = parsed.tags.find((tag) => tag.attrs.property === 'og:title');
    assert.equal(title?.attrs.content, 'A > B & C');
    assert.ok(parsed.tags.some((tag) => tag.attrs.property === 'og:description'));
});

for (const [key, rule] of [
    ['ogTitle', 'og:title'],
    ['ogDescription', 'og:description'],
    ['ogImage', 'og:image'],
    ['ogUrl', 'og:url'],
    ['robots', 'robots'],
    ['feed', 'feed'],
    ['favicon', 'favicon'],
] as const) {
    test(`a page without its ${rule} tag fails the ${rule} rule only`, () => {
        assert.deepEqual(rules(page({ [key]: '' })), [rule]);
    });
}

test('an empty og:title fails', () => {
    assert.deepEqual(rules(page({ ogTitle: '<meta property="og:title" content="  ">' })), ['og:title']);
});

// ── URLs ─────────────────────────────────────

test('a relative og:image or og:url fails', () => {
    assert.deepEqual(rules(page({ ogImage: '<meta property="og:image" content="/images/colosseum.jpg">' })), ['og:image']);
    assert.deepEqual(rules(page({ ogUrl: '<meta property="og:url" content="/colosseum">' })), ['og:url']);
});

test('a URL that only parses because URL() repairs it fails', () => {
    assert.equal(absoluteHttpHost('https:cover'), null);
    assert.equal(absoluteHttpHost('https:/cover.jpg'), null);
    assert.equal(absoluteHttpHost('https://'), null);
    assert.equal(absoluteHttpHost('ftp://example.test/a'), null);
    assert.equal(absoluteHttpHost('https://Example.test/a'), 'example.test');
    assert.deepEqual(rules(page({ ogImage: '<meta property="og:image" content="https:cover">' })), ['og:image']);
    assert.deepEqual(rules(page({ ogUrl: '<meta property="og:url" content="https:page">' })), ['og:url']);
});

test('og:url must sit on one of the website hostnames', () => {
    const on = (host: string): string => page({ ogUrl: `<meta property="og:url" content="https://${host}/colosseum">` });
    assert.deepEqual(rules(on('other.example')), ['og:url']);
    assert.deepEqual(rules(on('site.test')), ['og:url']);
    assert.deepEqual(rules(on('fr.example.test'), { hostnames: ['example.test', 'fr.example.test'] }), []);
    assert.deepEqual(rules(on('EXAMPLE.test')), []);
});

test('og:url on localhost is refused even when the website lists it', () => {
    for (const host of ['localhost', '127.0.0.1', 'localhost:4321']) {
        const html = page({ ogUrl: `<meta property="og:url" content="http://${host}/colosseum">` });
        assert.deepEqual(rules(html, { hostnames: ['example.test', 'localhost', '127.0.0.1'] }), ['og:url'], host);
    }
});

test('two og:url metas fail', () => {
    const html = page({}, '<meta property="og:url" content="https://example.test/other">');
    assert.deepEqual(rules(html), ['og:url']);
    assert.match(messages(html), /2 og:url metas/);
});

// ── Robots ───────────────────────────────────

test('a robots meta without max-image-preview:large fails', () => {
    assert.deepEqual(rules(page({ robots: '<meta name="robots" content="index, follow">' })), ['robots']);
    assert.deepEqual(rules(page({ robots: '<meta name="robots" content="max-image-preview:standard">' })), ['robots']);
});

test('the robots directive is read whatever its case and spacing', () => {
    assert.deepEqual(rules(page({ robots: '<meta name="ROBOTS" content="INDEX, Max-Image-Preview: Large">' })), []);
});

test('two robots metas fail, even when they agree', () => {
    const html = page({}, '<meta name="robots" content="max-image-preview:large">');
    assert.deepEqual(rules(html), ['robots']);
    assert.match(messages(html), /2 robots metas/);
});

test('contradicting robots directives fail', () => {
    assert.deepEqual(rules(page({ robots: '<meta name="robots" content="max-image-preview:large, max-image-preview:none">' })), ['robots']);
    assert.deepEqual(rules(page({ robots: '<meta name="robots" content="index, noindex, max-image-preview:large">' })), ['robots', 'robots']);
});

test('a googlebot meta contradicting the robots meta fails', () => {
    const html = page({}, '<meta name="googlebot" content="max-image-preview:none">');
    assert.deepEqual(rules(html), ['robots']);
});

test('a noindex on a route the CMS wants indexed is a refusal and switches no check off', () => {
    const html = page({ robots: NOINDEX, ogImage: '', feed: '' });
    assert.deepEqual(rules(html), ['robots', 'og:image', 'robots', 'feed']);
    assert.match(messages(html), /the CMS wants this route indexed but the page carries a noindex/);
});

for (const name of ['bingbot', 'googlebot-news', 'googlebot-image', 'yandex', 'slurp', 'duckduckbot', 'baiduspider', 'applebot', 'some-future-bot']) {
    test(`a noindex addressed to ${name} on an indexable route is a refusal`, () => {
        for (const content of ['noindex', 'NoIndex, follow', 'none']) {
            const html = page({}, `<meta name="${name}" content="${content}">`);
            assert.ok(rules(html).includes('robots'), content);
            assert.match(messages(html), new RegExp(`carries a noindex in its "${name}" meta`));
        }
    });
}

test('only crawler metas are read for a noindex: a description holding "none" is text', () => {
    assert.deepEqual(rules(page({ description: '<meta name="description" content="Reservations, none">' })), []);
    for (const tag of [
        '<meta name="keywords" content="tickets, none, noindex">',
        '<meta name="twitter:description" content="Queues, none">',
        '<meta property="og:description" content="Queues, none">',
        '<meta name="author" content="none">',
    ]) {
        assert.deepEqual(rules(page({}, tag)), [], tag);
    }
});

test('a stray googlebot noindex on an indexable route is a refusal too', () => {
    // Both the contradiction (index with noindex) and the noindex itself.
    assert.deepEqual(rules(page({}, '<meta name="googlebot" content="noindex">')), ['robots', 'robots']);
    assert.match(messages(page({}, '<meta name="googlebot" content="noindex">')), /wants this route indexed/);
});

test('a route the CMS keeps out of the index is asked for its favicon, one robots meta and its noindex', () => {
    const noindex = { robots: NOINDEX, ogImage: '', ogDescription: '', feed: '' };
    assert.deepEqual(rules(page(noindex), { indexable: false }), []);
    assert.deepEqual(rules(page({ ...noindex, favicon: '' }), { indexable: false }), ['favicon']);
    assert.deepEqual(rules(page(), { indexable: false }), ['robots']);
    assert.deepEqual(rules(page(noindex, NOINDEX), { indexable: false }), ['robots']);
});

// ── Feed, favicon ────────────────────────────

test('the feed link is not due when the website has no feed', () => {
    assert.deepEqual(rules(page({ feed: '' }), { hasFeed: false }), []);
});

test('an Atom feed link satisfies the feed rule', () => {
    assert.deepEqual(rules(page({ feed: '<link rel="alternate" type="application/atom+xml" href="/atom.xml">' })), []);
});

test('"shortcut icon" counts as a favicon, apple-touch-icon alone does not', () => {
    assert.deepEqual(rules(page({ favicon: '<link rel="shortcut icon" href="/favicon.ico">' })), []);
    assert.deepEqual(rules(page({ favicon: '<link rel="apple-touch-icon" href="/apple-touch-icon.png">' })), ['favicon']);
});

test('a website declared without a favicon passes without the link', () => {
    assert.deepEqual(rules(page({ favicon: '' }), { hasFavicon: false }), []);
    assert.deepEqual(rules(page({ favicon: '' }), { hasFavicon: true }), ['favicon']);
});

// ── Payload warnings ─────────────────────────

test('the payload switch is off: an empty payload warns until the back end supplies the values', () => {
    assert.equal(REFUSE_WHEN_PAYLOAD_IS_EMPTY, false);
});

test('a description or image the API payload did not carry is a warning, not a refusal', () => {
    const html = page({ ogDescription: '', ogImage: '' });
    const payload = { description: false, image: false };
    assert.deepEqual(rules(html, { payload }), []);
    assert.deepEqual(warnings(html, { payload }), ['og:description', 'og:image']);
});

test('a tag missing while the payload carried its value is a refusal', () => {
    const html = page({ ogDescription: '', ogImage: '' });
    assert.deepEqual(rules(html, { payload: { description: true, image: false } }), ['og:description']);
    assert.deepEqual(warnings(html, { payload: { description: true, image: false } }), ['og:image']);
    assert.deepEqual(rules(html, { payload: { description: false, image: true } }), ['og:image']);
});

test('an unknown payload is judged as if it carried both values', () => {
    assert.deepEqual(rules(page({ ogDescription: '', ogImage: '' })), ['og:description', 'og:image']);
});

test('an empty payload excuses only og:description and og:image', () => {
    const payload = { description: false, image: false };
    assert.deepEqual(rules(page({ ogTitle: '', ogUrl: '', robots: '' }), { payload }), ['og:title', 'og:url', 'robots']);
    assert.deepEqual(rules(page({ ogImage: '<meta property="og:image" content="/relative.jpg">' }), { payload }), ['og:image']);
});

test('the payload is read from raw fields, an empty string being no value', () => {
    assert.deepEqual(headPayloadOf({ descriptions: [undefined, null, ''], images: ['  ', null] }), { description: false, image: false });
    assert.deepEqual(headPayloadOf({ descriptions: [null, '', 'A snippet'], images: [undefined, 'https://cdn.example.test/a.jpg'] }), { description: true, image: true });
});

// ── Verification ─────────────────────────────

for (const name of ['google-site-verification', 'msvalidate.01', 'yandex-verification']) {
    test(`a ${name} meta fails the verification rule`, () => {
        assert.deepEqual(rules(page({}, `<meta name="${name}" content="abc123">`)), ['verification']);
    });
}

test('a verification meta is refused in the body, in a comment and on a noindex page', () => {
    const meta = '<meta name="Google-Site-Verification" content="abc123">';
    assert.deepEqual(rules(page({}, '', `<main>${meta}</main>`)), ['verification']);
    assert.deepEqual(rules(page({}, `<!-- ${meta} -->`)), ['verification']);
    assert.deepEqual(rules(page({ robots: NOINDEX }, meta), { indexable: false }), ['verification']);
});

test('verification file names are recognised', () => {
    assert.ok(isVerificationFile('google1234567890abcdef.html'));
    assert.ok(isVerificationFile('BingSiteAuth.xml'));
    assert.ok(isVerificationFile('yandex_0123456789abcdef.html'));
    assert.ok(!isVerificationFile('google-maps.html'));
    assert.ok(!isVerificationFile('index.html'));
});

// ── Redirect stubs, broken documents ─────────

const STUB = '<!doctype html><title>Redirecting to: /new</title><meta http-equiv="refresh" content="0;url=/new"><meta name="robots" content="noindex"><link rel="canonical" href="https://example.test/new">';

test('an immediate refresh to another URL is a redirect stub and is not asked for page tags', () => {
    assert.equal(isRedirectStub(parseHead(STUB)), true);
    assert.deepEqual(rules(STUB), []);
});

test('an immediate refresh to the page itself is not a redirect', () => {
    const own = '/fr/colisee';
    for (const target of ['/fr/colisee', '/fr/colisee/', 'https://example.test/fr/colisee/?x=1', '.']) {
        const html = page({ ogImage: '' }, `<meta http-equiv="refresh" content="0;url=${target}">`);
        assert.equal(isRedirectStub(parseHead(html), own, 'example.test'), false, target);
        assert.deepEqual(rules(html, { pagePath: own, pageHost: 'example.test' }), ['og:image'], target);
    }
    assert.equal(isRedirectStub(parseHead(STUB), '/old'), true);
});

test('an immediate refresh to the same path on another host is a redirect', () => {
    const refresh = (target: string): string => page({ ogImage: '' }, `<meta http-equiv="refresh" content="0;url=${target}">`);
    assert.equal(isRedirectStub(parseHead(refresh('https://other.test/a')), '/a', 'example.test'), true);
    assert.deepEqual(rules(refresh('https://other.test/a'), { pagePath: '/a', pageHost: 'example.test' }), []);
    // The page's own host, written in full or not, is a self-refresh.
    assert.equal(isRedirectStub(parseHead(refresh('https://EXAMPLE.test/a/')), '/a', 'example.test'), false);
    assert.equal(isRedirectStub(parseHead(refresh('/a')), '/a', 'example.test'), false);
    assert.deepEqual(rules(refresh('https://example.test/a'), { pagePath: '/a', pageHost: 'example.test' }), ['og:image']);
});

test('a page that refreshes itself after a delay is a normal page', () => {
    for (const content of ['300', '300; url=/colosseum', '5;url=/other']) {
        const html = page({ ogImage: '' }, `<meta http-equiv="refresh" content="${content}">`);
        assert.equal(isRedirectStub(parseHead(html)), false, content);
        assert.deepEqual(rules(html), ['og:image'], content);
    }
});

test('a document without a head fails', () => {
    assert.deepEqual(rules('<!doctype html><html><body><p>broken</p></body></html>'), ['head']);
});

test('tags printed inside a script or a comment do not count', () => {
    const html = page({ ogImage: '' }, '<!-- <meta property="og:image" content="https://cdn.example.test/a.jpg"> -->');
    assert.deepEqual(rules(html), ['og:image']);
});

// ──────────────────────────────────────────────
// Whole-build checks
// ──────────────────────────────────────────────

async function build(files: Record<string, string>): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'head-guard-'));
    for (const [name, body] of Object.entries(files)) {
        const target = path.join(root, name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, body);
    }
    return root;
}

function routes(...entries: Array<string | [string, Partial<BuildRoute>]>): BuildRoute[] {
    return entries.map((entry) => {
        const [routePath, extra] = typeof entry === 'string' ? [entry, {}] : entry;
        return { hostname: 'example.test', path: routePath, kind: 'page', indexable: true, ...extra } as BuildRoute;
    });
}

const onExample = (): string => 'example.test';

function expecting(routeMap: BuildRoute[] | null, extra: Partial<BuildExpectations> = {}): BuildExpectations {
    return { hasFavicon: true, hostnames: ['example.test'], routes: routeMap, ...extra };
}

function failed(report: BuildReport): Array<[string, HeadRule[]]> {
    return report.failures.map((failure) => [failure.file, failure.violations.map((violation) => violation.rule)]);
}

const P = page({ feed: '' });
const NOT_FOUND = page({ robots: NOINDEX, ogImage: '', feed: '' });

test('build: a complete build passes and counts what it read', async () => {
    const root = await build({
        'index.html': P,
        'fr/colisee/index.html': P,
        'hidden/index.html': page({ robots: NOINDEX, feed: '' }),
        'old/index.html': STUB,
        '404.html': NOT_FOUND,
        'data/index.html': '{"code":"rest_disabled"}',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes(
        '/', '/fr/colisee', ['/hidden', { indexable: false }], ['/old', { kind: 'redirect', indexable: false }],
    )));
    assert.deepEqual(report.failures, []);
    assert.equal(report.indexableCount, 2);
    assert.equal(report.noindexCount, 2);
    assert.equal(report.redirectCount, 1);
    assert.deepEqual(report.nonDocuments, ['data/index.html']);
    assert.equal(report.hasFeed, false);
    assert.match(
        formatBuildReport(report),
        /2 indexable page\(s\) checked, 2 noindex page\(s\) checked for favicon and robots only, 1 redirect\(s\), 1 non-document file\(s\) skipped \(data\/index\.html\)/,
    );
});

test('build: without a route list, or with an empty one, the build is refused', async () => {
    const root = await build({ '404.html': NOT_FOUND, 'favicon.ico': 'icon' });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(null))), [[WHOLE_BUILD, ['coverage']]]);
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting([]))), [[WHOLE_BUILD, ['coverage']]]);
    const onlyRedirects = routes(['/old', { kind: 'redirect', indexable: false }]);
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(onlyRedirects))), [[WHOLE_BUILD, ['coverage']]]);
});

test('build: a route whose output is a fragment or an error text is refused, not skipped', async () => {
    const root = await build({
        'index.html': P,
        'fr/colisee/index.html': '<div class="card">half a page</div>',
        'fr/forum/index.html': 'Internal Server Error',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee', '/fr/forum')));
    assert.deepEqual(failed(report), [['fr/colisee/index.html', ['coverage']], ['fr/forum/index.html', ['coverage']]]);
    assert.deepEqual(report.nonDocuments, []);
});

test('build: a route the build wrote no page for is refused', async () => {
    const root = await build({ 'index.html': P, 'favicon.ico': 'icon' });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee')));
    assert.deepEqual(failed(report), [['fr/colisee/index.html', ['coverage']]]);
});

test('build: a page route turned into a redirect stub is refused', async () => {
    const root = await build({ 'index.html': P, 'fr/colisee/index.html': STUB, 'favicon.ico': 'icon' });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee')))), [['fr/colisee/index.html', ['coverage']]]);
});

test('build: an HTML page the CMS does not list is refused', async () => {
    const root = await build({ 'index.html': P, 'stray/index.html': P, 'favicon.ico': 'icon' });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/')))), [['stray/index.html', ['coverage']]]);
});

test('build: indexability comes from the route list, a noindex in an indexable route is refused', async () => {
    const root = await build({ 'index.html': P, 'fr/colisee/index.html': page({ robots: NOINDEX, feed: '' }), 'favicon.ico': 'icon' });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee')));
    assert.deepEqual(failed(report), [['fr/colisee/index.html', ['robots', 'robots']]]);
    assert.equal(report.indexableCount, 2);
});

test('build: a page path with an accent finds its route and its payload record', async () => {
    const root = await build({ 'index.html': P, 'fr/colisée/index.html': page({ feed: '', ogDescription: '' }), 'favicon.ico': 'icon' });
    const buildRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'head-records-'));
    recordBuildRoutes(buildRoot, toBuildRoutes([{ path: '/', kind: 'landing' }, { path: '/fr/colis%C3%A9e', kind: 'page', indexable: true }], onExample));
    recordHeadPayload(buildRoot, '/fr/colis%C3%A9e/', { description: false, image: true });
    const report = await checkBuildDirectory(root, expecting(readBuildRoutes(buildRoot), { payloads: readHeadPayloads(buildRoot) }));
    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.warnings.map((warning) => warning.file), ['fr/colisée/index.html']);
});

test('build: a favicon link to a file the build did not write fails', async () => {
    const root = await build({ 'index.html': P });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/')))), [['index.html', ['favicon']]]);
});

test('build: a favicon on another origin or in a data URI is not looked up', async () => {
    const root = await build({
        'index.html': page({ feed: '', favicon: '<link rel="icon" href="https://cdn.example.test/icon.png">' }),
        'a/index.html': page({ feed: '', favicon: '<link rel="icon" href="data:image/svg+xml,%3Csvg/%3E">' }),
    });
    assert.deepEqual((await checkBuildDirectory(root, expecting(routes('/', '/a')))).failures, []);
});

test('build: an og:image on the website host must be a file of the build', async () => {
    const own = page({ feed: '', ogImage: '<meta property="og:image" content="https://example.test/images/cover.jpg">' });
    const missing = await build({ 'index.html': own, 'favicon.ico': 'icon' });
    assert.deepEqual(failed(await checkBuildDirectory(missing, expecting(routes('/')))), [['index.html', ['og:image']]]);
    const present = await build({ 'index.html': own, 'favicon.ico': 'icon', 'images/cover.jpg': 'jpg' });
    assert.deepEqual((await checkBuildDirectory(present, expecting(routes('/')))).failures, []);
});

test('build: a website declared without a favicon passes with no link and no file', async () => {
    const root = await build({ 'index.html': page({ feed: '', favicon: '' }) });
    assert.deepEqual((await checkBuildDirectory(root, expecting(routes('/'), { hasFavicon: false }))).failures, []);
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/')))), [['index.html', ['favicon']]]);
});

test('build: a favicon link without its file is refused even on a website declared without one', async () => {
    const root = await build({ 'index.html': P });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/'), { hasFavicon: false }))), [['index.html', ['favicon']]]);
});

test('build: a feed file, per-locale included, makes the feed link due on every indexable page', async () => {
    const root = await build({
        'index.html': page({ feed: '<link rel="alternate" type="application/rss+xml" href="/fr/feed.xml">' }),
        'about/index.html': P,
        'fr/feed.xml': '<?xml version="1.0"?>\n<rss version="2.0"><channel/></rss>',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/about')));
    assert.equal(report.hasFeed, true);
    assert.deepEqual(failed(report), [['about/index.html', ['feed']]]);
});

test('build: an XML file that is not a feed does not make one due, whatever its name', async () => {
    const root = await build({
        'index.html': P,
        'index.xml': '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>',
        'feed.xml': '<?xml version="1.0"?><catalog/>',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/')));
    assert.equal(report.hasFeed, false);
    assert.deepEqual(report.failures, []);
});

test('build: a shipped feed that no page links is refused on its own', async () => {
    const root = await build({
        'index.html': P,
        'atom.xml': '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"/>',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/')));
    assert.deepEqual(failed(report), [['atom.xml', ['feed']], ['index.html', ['feed']]]);
    assert.match(formatBuildReport(report), /ships a feed \(atom\.xml\) that no page links/);
});

test('build: one page linking a feed makes it due on the others, and the link must find its file', async () => {
    const root = await build({ 'index.html': page(), 'about/index.html': P, 'favicon.ico': 'icon' });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/', '/about')))), [
        ['about/index.html', ['feed']],
        ['index.html', ['feed']],
    ]);
});

test('build: a search-console verification file fails', async () => {
    const root = await build({
        'index.html': P,
        'google1234567890abcdef.html': 'google-site-verification: google1234567890abcdef.html',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/')));
    assert.deepEqual(failed(report), [['google1234567890abcdef.html', ['verification']]]);
    assert.match(formatBuildReport(report), /verification \(1\)/);
});

test('build: a verification tag in a redirect stub fails', async () => {
    const root = await build({
        'index.html': P,
        'old/index.html': `${STUB}<meta name="google-site-verification" content="abc">`,
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', ['/old', { kind: 'redirect', indexable: false }])));
    assert.deepEqual(failed(report), [['old/index.html', ['verification']]]);
});

test('build: pages the payload left empty are listed as warnings and do not refuse', async () => {
    const root = await build({
        'index.html': page({ feed: '', ogDescription: '', ogImage: '' }),
        'fr/colisee/index.html': page({ feed: '', ogDescription: '' }),
        'about/index.html': page({ feed: '', ogDescription: '' }),
        'contact/index.html': P,
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee', '/about', '/contact'), {
        payloads: new Map([
            ['/', { description: false, image: false }],
            ['/fr/colisee', { description: false, image: true }],
            ['/about', { description: true, image: true }],
        ]),
    }));
    assert.deepEqual(failed(report), [['about/index.html', ['og:description']]]);
    assert.deepEqual(report.warnings.map((w) => [w.file, w.violations.map((v) => v.rule)]), [
        ['fr/colisee/index.html', ['og:description']],
        ['index.html', ['og:description', 'og:image']],
    ]);
    const text = formatBuildReport(report);
    assert.match(text, /REFUSED/);
    assert.match(text, /WARNING, not refused/);
    assert.match(text, /fr\/colisee\/index\.html: og:description missing: the API payload carries no value for it/);
});

test('build: more than half of the indexable pages only warning refuses the build', async () => {
    assert.equal(MAX_WARNING_SHARE, 0.5);
    const empty = page({ feed: '', ogDescription: '' });
    const noDescription = { description: false, image: true };
    const files = { 'a/index.html': empty, 'b/index.html': empty, 'c/index.html': empty, 'd/index.html': P, 'favicon.ico': 'icon' };
    const root = await build(files);
    const routeMap = routes('/a', '/b', '/c', '/d');

    const threeOfFour = await checkBuildDirectory(root, expecting(routeMap, {
        payloads: new Map([['/a', noDescription], ['/b', noDescription], ['/c', noDescription]]),
    }));
    assert.deepEqual(failed(threeOfFour), [[WHOLE_BUILD, ['payload']]]);
    assert.match(formatBuildReport(threeOfFour), /3 of 4 indexable content pages only warn/);

    const half = await build({ ...files, 'c/index.html': P });
    const twoOfFour = await checkBuildDirectory(half, expecting(routeMap, {
        payloads: new Map([['/a', noDescription], ['/b', noDescription]]),
    }));
    assert.deepEqual(twoOfFour.failures, []);
    assert.equal(twoOfFour.warnings.length, 2);
});

test('build: the warning share is not read on a rebuild of a few pages', async () => {
    const root = await build({ 'index.html': page({ feed: '', ogDescription: '' }), 'favicon.ico': 'icon' });
    const report = await checkBuildDirectory(root, expecting(routes('/'), { payloads: new Map([['/', { description: false, image: true }]]) }));
    assert.deepEqual(report.failures, []);
    assert.equal(report.warnings.length, 1);
});

// ── Records and helpers ──────────────────────

test('payload record: written per page, read back by path', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'head-payload-'));
    assert.equal(readHeadPayloads(root).size, 0);
    recordHeadPayload(root, '/fr/colisee/', { description: false, image: true });
    recordHeadPayload(root, '/', { description: true, image: false });
    const payloads = readHeadPayloads(root);
    assert.deepEqual(payloads.get('/fr/colisee'), { description: false, image: true });
    assert.deepEqual(payloads.get('/'), { description: true, image: false });
});

test('route record: the feed becomes routes, read back by path; absent record reads as null', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'build-routes-'));
    assert.equal(readBuildRoutes(root), null);
    recordBuildRoutes(root, toBuildRoutes([
        { path: '/', kind: 'landing', locale: 'en' },
        { path: '/fr/colisee/', kind: 'page', locale: 'fr', indexable: false },
        { path: '/old', kind: 'redirect', locale: 'en' },
    ], (locale) => (locale === 'fr' ? 'FR.example.test' : 'example.test')));
    assert.deepEqual(readBuildRoutes(root), [
        { hostname: 'example.test', path: '/', kind: 'landing', indexable: true },
        { hostname: 'fr.example.test', path: '/fr/colisee', kind: 'page', indexable: false },
        { hostname: 'example.test', path: '/old', kind: 'redirect', indexable: false },
    ]);
});

test('page paths: a built file and its URL name the same page, encoded or not', () => {
    assert.equal(normalisePagePath('fr/colisee/index.html'), '/fr/colisee');
    assert.equal(normalisePagePath('/fr/colisee/'), '/fr/colisee');
    assert.equal(normalisePagePath('index.html'), '/');
    assert.equal(normalisePagePath('/'), '/');
    assert.equal(normalisePagePath('404.html'), '/404');
    assert.equal(normalisePagePath('/fr/colis%C3%A9e'), normalisePagePath('fr/colisée/index.html'));
    assert.equal(normalisePagePath('/100%'), '/100%');
});

test('a child process ended by a signal is a failure', () => {
    assert.equal(childExitCode(null), 1);
    assert.equal(childExitCode(0), 0);
    assert.equal(childExitCode(3), 3);
});

// ── Second review pass ───────────────────────

test('build: a route is a hostname and a path, the same path on two hostnames keeps both verdicts', async () => {
    // `/` is indexable on the build hostname and noindex on the French one.
    const root = await build({ 'index.html': P, 'favicon.ico': 'icon' });
    const list = [
        ...routes('/'),
        ...routes(['/', { hostname: 'fr.example.test', indexable: false }]),
    ];
    const hostnames = ['example.test', 'fr.example.test'];
    const report = await checkBuildDirectory(root, expecting(list, { hostnames }));
    assert.deepEqual(report.failures, []);
    assert.equal(report.indexableCount, 1);
    // Read as the French hostname's tree, the same file is a noindex route without its noindex.
    const asFrench = await checkBuildDirectory(root, expecting(list, { hostnames: ['fr.example.test', 'example.test'] }));
    assert.deepEqual(failed(asFrench), [['index.html', ['robots']]]);
});

test('build: two CMS rows for one hostname and path that disagree on indexability are refused', async () => {
    const root = await build({ 'index.html': P, 'favicon.ico': 'icon' });
    const report = await checkBuildDirectory(root, expecting([...routes('/'), ...routes(['/', { indexable: false }])]));
    assert.deepEqual(failed(report), [[WHOLE_BUILD, ['coverage']]]);
    assert.match(formatBuildReport(report), /lists example\.test\/ twice and disagrees with itself/);
    const agreeing = await checkBuildDirectory(root, expecting([...routes('/'), ...routes('/')]));
    assert.deepEqual(agreeing.failures, []);
});

test('build: a redirect stub where the CMS lists no redirect is refused', async () => {
    const root = await build({ 'index.html': P, 'stray/index.html': STUB, 'favicon.ico': 'icon' });
    const report = await checkBuildDirectory(root, expecting(routes('/')));
    assert.deepEqual(failed(report), [['stray/index.html', ['coverage']]]);
    assert.equal(report.redirectCount, 0);
});

test('build: a page route that refreshes to itself is checked as a page, not waved through as a stub', async () => {
    const self = page({ feed: '', ogImage: '' }, '<meta http-equiv="refresh" content="0;url=/fr/colisee/">');
    const root = await build({ 'index.html': P, 'fr/colisee/index.html': self, 'favicon.ico': 'icon' });
    assert.deepEqual(failed(await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee')))), [['fr/colisee/index.html', ['og:image']]]);
});

const RSS = '<?xml version="1.0"?>\n<rss version="2.0"><channel/></rss>';
const feedLink = (href: string): string => `<link rel="alternate" type="application/rss+xml" href="${href}">`;

test('build: a feed link must point at a feed file the build ships', async () => {
    const root = await build({
        'index.html': page({ feed: feedLink('/feed.xml') }),
        'about/index.html': page({ feed: feedLink('/rss.xml') }),
        'contact/index.html': page({ feed: feedLink('https://feeds.other.example/site.xml') }),
        'feed.xml': RSS,
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/about', '/contact')));
    assert.deepEqual(failed(report), [['about/index.html', ['feed']], ['contact/index.html', ['feed']]]);
    assert.match(formatBuildReport(report), /feed link points at \/rss\.xml, which is not a feed the build ships/);
});

test('build: with per-locale feeds a page links the feed of its own locale', async () => {
    const root = await build({
        'index.html': page({ feed: feedLink('/feed.xml') }),
        'fr/colisee/index.html': page({ feed: feedLink('/fr/feed.xml') }),
        'fr/forum/index.html': page({ feed: feedLink('/feed.xml') }),
        'feed.xml': RSS,
        'fr/feed.xml': RSS,
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee', '/fr/forum')));
    assert.deepEqual(failed(report), [['fr/forum/index.html', ['feed']]]);
    assert.match(formatBuildReport(report), /links feed\.xml but the feed of its own locale is fr\/feed\.xml/);
});

test('build: landings and authors that warn never count towards the warning bound', async () => {
    const warns = page({ feed: '', ogDescription: '', ogImage: '' });
    const empty = { description: false, image: false };
    // Three locale landings that always warn, two complete content pages.
    const root = await build({
        'index.html': warns, 'fr/index.html': warns, 'de/index.html': warns,
        'colosseum/index.html': P, 'forum/index.html': P, 'favicon.ico': 'icon',
    });
    const list = routes(['/', { kind: 'landing' }], ['/fr', { kind: 'landing' }], ['/de', { kind: 'landing' }], '/colosseum', '/forum');
    const report = await checkBuildDirectory(root, expecting(list, { payloads: new Map([['/', empty], ['/fr', empty], ['/de', empty]]) }));
    assert.deepEqual(report.failures, []);
    assert.equal(report.warnings.length, 3);

    // Many warning landings and authors do not hide content pages either:
    // 3 of 4 content pages warning still refuses.
    const many = await build({
        'index.html': warns, 'authors/a/index.html': warns,
        'a/index.html': warns, 'b/index.html': warns, 'c/index.html': warns, 'd/index.html': P, 'favicon.ico': 'icon',
    });
    const manyRoutes = routes(['/', { kind: 'landing' }], ['/authors/a', { kind: 'author' }], '/a', '/b', '/c', '/d');
    const refusedReport = await checkBuildDirectory(many, expecting(manyRoutes, {
        payloads: new Map([['/', empty], ['/authors/a', empty], ['/a', empty], ['/b', empty], ['/c', empty]]),
    }));
    assert.deepEqual(failed(refusedReport), [[WHOLE_BUILD, ['payload']]]);
    assert.match(formatBuildReport(refusedReport), /3 of 4 indexable content pages only warn/);
});

test('build: a malformed percent sequence in a link is a readable refusal, not a crash', async () => {
    const root = await build({
        'index.html': page({ feed: '', favicon: '<link rel="icon" href="/fav%E0%A4%A.ico">' }),
        'a/index.html': page({ feed: '', ogImage: '<meta property="og:image" content="https://example.test/img%ZZ.jpg">' }),
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/a')));
    assert.deepEqual(failed(report), [['a/index.html', ['og:image']], ['index.html', ['favicon']]]);
    assert.match(formatBuildReport(report), /malformed percent-encoding in a URL of the page: \/fav%E0%A4%A\.ico/);
});

test('build: a page route that refreshes to the same path on another host is a stub, refused as a page route', async () => {
    const away = page({ feed: '' }, '<meta http-equiv="refresh" content="0;url=https://other.test/a">');
    const root = await build({ 'index.html': P, 'a/index.html': away, 'favicon.ico': 'icon' });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/a')));
    assert.deepEqual(failed(report), [['a/index.html', ['coverage']]]);
    assert.match(formatBuildReport(report), /the output of this route is a redirect stub/);
});

test('build: with several feeds in its feed directory, a page linking any one of them passes', async () => {
    const ATOM = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"/>';
    const atomLink = '<link rel="alternate" type="application/atom+xml" href="/fr/atom.xml">';
    const root = await build({
        'index.html': page({ feed: feedLink('/feed.xml') }),
        'fr/colisee/index.html': page({ feed: feedLink('/fr/feed.xml') }),
        'fr/forum/index.html': page({ feed: atomLink }),
        'fr/thermes/index.html': page({ feed: feedLink('/feed.xml') }),
        'feed.xml': RSS,
        'fr/feed.xml': RSS,
        'fr/atom.xml': ATOM,
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee', '/fr/forum', '/fr/thermes')));
    assert.deepEqual(failed(report), [['fr/thermes/index.html', ['feed']]]);
    assert.match(formatBuildReport(report), /the feed of its own locale is fr\/atom\.xml or fr\/feed\.xml/);
});

// ── Final read ───────────────────────────────

test('the head ends at an explicit <body> when </head> is left out', () => {
    const inBody = `<!doctype html><html><head><title>t</title><meta name="robots" content="index, follow, max-image-preview:large">
<body>${Object.values(TAGS).join('')}<main><h1>Colosseum</h1></main></body></html>`;
    const found = rules(inBody);
    for (const rule of ['og:title', 'og:description', 'og:image', 'og:url', 'favicon', 'feed']) {
        assert.ok(found.includes(rule as never), rule);
    }
    // Same tags before the body, </head> still omitted: a complete head.
    const inHead = `<!doctype html><html><head><title>t</title>${Object.values(TAGS).join('')}
<body class="home"><main><h1>Colosseum</h1></main></body></html>`;
    assert.deepEqual(rules(inHead), []);
    // A <body> inside a comment or a script does not end the head.
    assert.deepEqual(rules(page({}, '<!-- <body> --><script>var s = "<body>";</script>')), []);
});

test('build: a relative favicon resolves against the <base href> of the page', async () => {
    const icon = (href: string, base: string): string => page({ feed: '', favicon: `<link rel="icon" href="${href}">` }, `<base href="${base}">`);
    const root = await build({
        'index.html': P,
        'fr/colisee/index.html': icon('assets/icon.png', '/'),
        'fr/forum/index.html': icon('icon.png', 'https://example.test/assets/'),
        'fr/thermes/index.html': icon('missing.png', '/assets/'),
        'fr/cdn/index.html': icon('icon.png', 'https://cdn.other.test/'),
        'fr/plain/index.html': page({ feed: '', favicon: '<link rel="icon" href="../../assets/icon.png">' }),
        'assets/icon.png': 'icon',
        'favicon.ico': 'icon',
    });
    const report = await checkBuildDirectory(root, expecting(routes('/', '/fr/colisee', '/fr/forum', '/fr/thermes', '/fr/cdn', '/fr/plain')));
    assert.deepEqual(failed(report), [['fr/thermes/index.html', ['favicon']]]);
});
