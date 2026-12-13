/**
 * Locks the post-deployment crawler check: which pages it samples,
 * and what it reports when an agent gets another answer than the
 * baseline browser.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    CRAWLER_AGENTS,
    NOT_FOUND_PROBE,
    diffHeads,
    headSignature,
    judgePage,
    measureMainContent,
    pickSamplePages,
    type AgentAnswer,
    type SamplePage,
} from '../src/lib/crawler-check.ts';

const BODY_TEXT = 'The Colosseum opens at 8:30 and the last entry is one hour before closing time.';

function html(options: { title?: string; head?: string; main?: string | null } = {}): string {
    const main = options.main === undefined ? `<h1>Colosseum</h1><p>${BODY_TEXT}</p>` : options.main;
    return `<!doctype html><html><head><title>${options.title ?? 'Colosseum'}</title>`
        + '<meta name="robots" content="max-image-preview:large">'
        + '<link rel="canonical" href="https://example.test/colosseum">'
        + '<script type="application/ld+json">{"@type":"Article"}</script>'
        + `${options.head ?? ''}</head><body><header>Site</header>`
        + `${main === null ? '' : `<main>${main}</main>`}<script>var a = "<main>";</script></body></html>`;
}

function answer(agent: string, overrides: Partial<AgentAnswer> = {}): AgentAnswer {
    return { agent, status: 200, location: null, html: html(), error: null, ...overrides };
}

const PAGE: SamplePage = { type: 'page:guide', path: '/colosseum', expectedStatus: 200 };

test('agents: a browser baseline first, then Googlebot desktop and smartphone, then Bingbot', () => {
    assert.deepEqual(CRAWLER_AGENTS.map((agent) => agent.name), ['browser', 'googlebot-desktop', 'googlebot-smartphone', 'bingbot']);
    assert.doesNotMatch(CRAWLER_AGENTS[0].userAgent, /bot/i);
    assert.match(CRAWLER_AGENTS[1].userAgent, /Googlebot\/2\.1/);
    assert.match(CRAWLER_AGENTS[2].userAgent, /Mobile Safari.*Googlebot\/2\.1/);
    assert.match(CRAWLER_AGENTS[3].userAgent, /bingbot\/2\.0/);
});

test('sampling: one page per kind and page type, indexable first, redirects out, 404 probe last', () => {
    const samples = pickSamplePages(
        [
            { path: '/', kind: 'landing', ref: 'landing:en' },
            { path: '/fr/', kind: 'landing', ref: 'landing:fr' },
            { path: '/old', kind: 'redirect', ref: 'redirect:page:1' },
            { path: '/hidden-guide', kind: 'page', ref: 'page:1', indexable: false },
            { path: '/colosseum', kind: 'page', ref: 'page:2', indexable: true },
            { path: '/forum', kind: 'page', ref: 'page:3', indexable: true },
            { path: '/about', kind: 'page', ref: 'page:4', indexable: true },
            { path: '/loose', kind: 'page', ref: 'page:5' },
            { path: '/authors/sophie', kind: 'author', ref: 'author:sophie' },
        ],
        new Map<number, string | null>([[1, 'guide'], [2, 'guide'], [3, 'guide'], [4, 'about'], [5, null]]),
    );
    assert.deepEqual(samples, [
        { type: 'author', path: '/authors/sophie', expectedStatus: 200 },
        { type: 'landing', path: '/', expectedStatus: 200 },
        { type: 'page:about', path: '/about', expectedStatus: 200 },
        { type: 'page:guide', path: '/colosseum', expectedStatus: 200 },
        { type: 'page:untyped', path: '/loose', expectedStatus: 200 },
        NOT_FOUND_PROBE,
    ]);
});

test('sampling: only the locales served at the tested hostname are sampled', () => {
    const urls = [
        { path: '/', kind: 'landing', ref: 'landing:en', locale: 'en' },
        { path: '/colosseum', kind: 'page', ref: 'page:2', locale: 'en' },
        { path: '/fr/', kind: 'landing', ref: 'landing:fr', locale: 'fr' },
        { path: '/fr/colisee', kind: 'page', ref: 'page:3', locale: 'fr' },
        { path: '/de/kolosseum', kind: 'page', ref: 'page:4', locale: 'de' },
    ];
    const types = new Map<number, string | null>([[2, 'guide'], [3, 'guide'], [4, 'guide']]);
    assert.deepEqual(pickSamplePages(urls, types, ['fr']).map((sample) => sample.path), ['/fr/', '/fr/colisee', NOT_FOUND_PROBE.path]);
    assert.deepEqual(pickSamplePages(urls, types, ['en', 'fr']).map((sample) => sample.path), ['/', '/colosseum', NOT_FOUND_PROBE.path]);
    assert.deepEqual(pickSamplePages(urls, types, ['de']).map((sample) => sample.path), ['/de/kolosseum', NOT_FOUND_PROBE.path]);
});

test('main content: text inside <main> only, scripts left out', () => {
    const measured = measureMainContent(html());
    assert.equal(measured.textLength, `Colosseum ${BODY_TEXT}`.length);
    assert.equal(measured.hasH1, true);
    assert.equal(measureMainContent(html({ main: null })).textLength, 0);
});

test('main content: same text gives the same digest, other markup or not', () => {
    const a = measureMainContent(html());
    const b = measureMainContent(html({ main: `<h1 class="x">Colosseum</h1>\n<div><p>${BODY_TEXT}</p></div>` }));
    assert.equal(a.textHash, b.textHash);
});

test('head signature: same head gives the same lines, a changed tag shows on both sides', () => {
    assert.deepEqual(diffHeads(headSignature(html()), headSignature(html())), { missing: [], added: [] });
    const difference = diffHeads(headSignature(html()), headSignature(html({ title: 'Other' })));
    assert.deepEqual(difference, { missing: ['title: Colosseum'], added: ['title: Other'] });
});

test('head signature: a changed JSON-LD block is seen', () => {
    const other = html().replace('"Article"', '"WebPage"');
    const difference = diffHeads(headSignature(html()), headSignature(other));
    assert.equal(difference.missing.length, 1);
    assert.match(difference.missing[0], /^json-ld /);
});

test('judging: identical answers raise nothing', () => {
    const verdicts = judgePage(PAGE, [answer('browser'), answer('googlebot-desktop')]);
    assert.deepEqual(verdicts.map((verdict) => verdict.problems), [[], []]);
});

test('judging: a blocked crawler is reported with its status', () => {
    const verdicts = judgePage(PAGE, [answer('browser'), answer('bingbot', { status: 403, html: '<html><head><title>Denied</title></head><body>Forbidden</body></html>' })]);
    assert.ok(verdicts[1].problems.includes('status 403, expected 200'));
    assert.deepEqual(verdicts[0].problems, []);
});

test('judging: a redirect is reported with its target, not followed', () => {
    const verdicts = judgePage(PAGE, [answer('browser', { status: 301, location: 'https://example.test/new', html: '' })]);
    assert.deepEqual(verdicts[0].problems, ['status 301, expected 200 (redirects to https://example.test/new)']);
});

test('judging: a page served without its main content fails', () => {
    for (const main of [null, '', '<div></div>']) {
        const verdicts = judgePage(PAGE, [answer('browser', { html: html({ main }) })]);
        assert.deepEqual(verdicts[0].problems, ['main content absent: no text in <main>']);
    }
});

test('judging: a page that is short for every agent is not a failure', () => {
    const short = html({ main: '<h1>Contact</h1>' });
    const verdicts = judgePage(PAGE, [answer('browser', { html: short }), answer('bingbot', { html: short })]);
    assert.deepEqual(verdicts.map((verdict) => verdict.problems), [[], []]);
});

test('judging: another text of the same length is seen', () => {
    const swapped = html({ main: `<h1>Colosseum</h1><p>${BODY_TEXT.replace('8:30', '9:45')}</p>` });
    const [, verdict] = judgePage(PAGE, [answer('browser'), answer('googlebot-desktop', { html: swapped })]);
    assert.equal(verdict.mainTextLength, measureMainContent(html()).textLength);
    assert.deepEqual(verdict.problems, [`main content differs from browser: ${verdict.mainTextLength} characters against ${verdict.mainTextLength}`]);
});

test('judging: a crawler served another head or a thinner page is reported against the baseline', () => {
    const cloaked = html({ head: '<meta name="robots" content="noindex">', main: `<h1>Colosseum</h1><p>${BODY_TEXT.slice(0, 55)}</p>` });
    const [, verdict] = judgePage(PAGE, [answer('browser'), answer('googlebot-desktop', { html: cloaked })]);
    assert.ok(verdict.problems.some((problem) => problem.startsWith('main content differs from browser')));
    assert.ok(verdict.problems.includes('head adds, against browser: meta content="noindex" name="robots"'));
});

test('judging: a failed request is reported and is not compared', () => {
    const [, verdict] = judgePage(PAGE, [answer('browser'), answer('bingbot', { status: 0, html: '', error: 'connect ECONNREFUSED' })]);
    assert.deepEqual(verdict.problems, ['request failed: connect ECONNREFUSED']);
});

test('judging: the 404 probe passes on a 404 and fails on a soft 200', () => {
    assert.deepEqual(judgePage(NOT_FOUND_PROBE, [answer('browser', { status: 404 })])[0].problems, []);
    assert.deepEqual(judgePage(NOT_FOUND_PROBE, [answer('browser')])[0].problems, ['status 200, expected 404']);
});
