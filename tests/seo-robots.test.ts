/**
 * Locks the page's single robots meta and the favicon each theme
 * names: both are read by the build's head guard, which refuses a
 * build that lacks them.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { antiFootprintTemplates, getAntiFootprint } from '../src/lib/anti-footprint/registry.ts';
import { spawnSync } from 'node:child_process';
import { linkedFaviconResponses, websiteHasFavicon } from '../src/lib/anti-footprint/favicon.ts';
import { tierConfig } from '../src/lib/seo-tier.ts';
import { resolveRobotsContent } from '../src/lib/seo.ts';

const YOAST = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

test('an indexable page allows the large image preview', () => {
    assert.equal(resolveRobotsContent(false), 'max-image-preview:large');
    assert.equal(resolveRobotsContent(false, { extraMeta: [{ name: 'generator', content: 'Hugo 0.128.0' }] }), 'max-image-preview:large');
});

test('a theme robots line carrying the directive is kept as the single robots meta', () => {
    assert.equal(resolveRobotsContent(false, { extraMeta: [{ name: 'robots', content: YOAST }] }), YOAST);
});

test('a theme robots line without the directive is replaced', () => {
    assert.equal(resolveRobotsContent(false, { extraMeta: [{ name: 'robots', content: 'index, follow' }] }), 'max-image-preview:large');
});

test('a noindex page says only noindex, whatever the theme prints', () => {
    assert.equal(resolveRobotsContent(true, { extraMeta: [{ name: 'robots', content: YOAST }] }), 'noindex, follow');
});

test('a website with a favicon names it and ships it; one without does neither', async () => {
    const ctx = { loadAsset: async (name: string): Promise<Buffer> => Buffer.from(name) };
    const seen = new Set<string>();
    for (const template of antiFootprintTemplates()) {
        const config = getAntiFootprint(template);
        for (let i = 0; i < 200; i++) {
            const website = { slug: `site-${i}`, fingerprint_preset: null };
            const hasFavicon = websiteHasFavicon(config, website);
            const icons = (config.seoExtras(website.slug).extraLinks ?? []).filter((link) => link.rel.split(' ').includes('icon'));
            const files = (await config.fakeResponses(website.slug, ctx)).filter((spec) => spec.mime === 'image/x-icon');
            assert.equal(icons.length > 0, hasFavicon, `${template} / ${website.slug}: link does not follow websiteHasFavicon`);
            assert.equal(files.length > 0, hasFavicon, `${template} / ${website.slug}: file does not follow websiteHasFavicon`);
            seen.add(`${template}:${hasFavicon}`);
        }
    }
    // The presets declared without an icon are still drawn, and still honoured.
    assert.ok(seen.has('wp-classic:false') && seen.has('wp-classic:true'));
    assert.ok(seen.has('bootstrap-classic:false') && seen.has('bootstrap-classic:true'));
    assert.ok(!seen.has('basic:false') && !seen.has('drupal-bartik:false'));
});

test('a pinned preset decides the favicon like a drawn one', () => {
    const wp = getAntiFootprint('wp-classic');
    assert.equal(websiteHasFavicon(wp, { slug: 'any', fingerprint_preset: 'fresh-install' }), false);
    assert.equal(websiteHasFavicon(wp, { slug: 'any', fingerprint_preset: 'yoast-managed' }), true);
    assert.deepEqual((wp.seoExtras('any', 'fresh-install').extraLinks ?? []).filter((link) => link.rel === 'icon'), []);
});

test('og:image is not part of the SEO tier: only the twitter tags vary', () => {
    for (const tier of ['featured', 'standard', 'light'] as const) {
        assert.deepEqual(Object.keys(tierConfig(tier)).sort(), ['emitTwitter', 'emitTwitterImage']);
    }
    assert.equal(tierConfig('light').emitTwitter, false);
});

test('a favicon named in the head is a file the theme ships', async () => {
    const ctx = { loadAsset: async (name: string): Promise<Buffer> => Buffer.from(name) };
    for (const template of antiFootprintTemplates()) {
        const config = getAntiFootprint(template);
        for (let i = 0; i < 200; i++) {
            const slug = `site-${i}`;
            const icons = (config.seoExtras(slug).extraLinks ?? []).filter((link) => link.rel.split(' ').includes('icon'));
            const shipped = (await config.fakeResponses(slug, ctx)).map((spec) => spec.urlPath);
            for (const icon of icons) {
                assert.ok(shipped.includes(icon.href), `${template} / ${slug}: ${icon.href} is linked but not shipped`);
            }
        }
    }
});

test('the asset step, when it only writes the favicon, writes the linked icon and nothing else', async () => {
    const ctx = { loadAsset: async (name: string): Promise<Buffer> => Buffer.from(name) };
    const wp = getAntiFootprint('wp-classic');
    // `yoast-managed` ships a favicon AND a fake /wp-json/ response.
    const all = await wp.fakeResponses('any', ctx, 'yoast-managed');
    assert.ok(all.some((spec) => spec.urlPath === '/wp-json/index.html'));
    assert.deepEqual(
        linkedFaviconResponses(wp.seoExtras('any', 'yoast-managed'), all).map((spec) => spec.urlPath),
        ['/favicon.ico'],
    );
    assert.deepEqual(linkedFaviconResponses(wp.seoExtras('any', 'fresh-install'), await wp.fakeResponses('any', ctx, 'fresh-install')), []);

    // Drupal's core droplet: the linked path only, not its /favicon.ico mirror.
    const drupal = getAntiFootprint('drupal-bartik');
    assert.deepEqual(
        linkedFaviconResponses(drupal.seoExtras('any', 'd10-fresh'), await drupal.fakeResponses('any', ctx, 'd10-fresh')).map((spec) => spec.urlPath),
        ['/core/misc/favicon.ico'],
    );
});

test('a preview build says loudly that the head guard did not run', () => {
    const result = spawnSync(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings=ExperimentalWarning', 'scripts/check-head.ts'],
        { env: { ...process.env, WEBSITE_BUILD_HOSTNAME: 'guard-test.invalid', FOUNDRY_PREVIEW_TOKEN: 'preview' }, encoding: 'utf-8' },
    );
    assert.equal(result.status, 0);
    assert.match(result.stderr, /HEAD GUARD NOT RUN: FOUNDRY_PREVIEW_TOKEN is set/);
    assert.match(result.stderr, /NOTHING was checked/);
});
