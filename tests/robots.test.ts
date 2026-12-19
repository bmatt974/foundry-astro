/**
 * `/robots.txt` — the theme template plus the website's affiliate
 * redirect prefix closed to crawlers (lib/robots.ts), checked on the
 * helper and through the route itself.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { AFFILIATE_PROXY_PREFIXES } from '../src/lib/affiliate-prefixes.ts';
import { antiFootprintTemplates, getAntiFootprint } from '../src/lib/anti-footprint/registry.ts';
import { addRuleForAllAgents, renderRobotsTxt } from '../src/lib/robots.ts';
import { GET } from '../src/pages/robots.txt.ts';

const SITEMAP_URL = 'https://site-a.test/sitemap.xml';

/** The rules a crawler reading the file applies to `User-agent: *`:
 *  every non-comment line from that line to the end of its group. */
function wildcardGroupRules(body: string): string[] {
    const lines = body.split('\n').map((line) => line.trim());
    const start = lines.findIndex((line) => /^user-agent:\s*\*$/i.test(line));
    assert.notEqual(start, -1, 'the body has a `User-agent: *` group');
    const rules: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (line === '' || /^(user-agent|sitemap)\s*:/i.test(line)) {
            break;
        }
        if (!line.startsWith('#')) {
            rules.push(line);
        }
    }
    return rules;
}

/** Calls the route the way Astro does, with only what it reads. */
async function serveRobotsTxt(tenant: unknown): Promise<Response> {
    const context = { locals: { tenant }, url: new URL('https://site-a.test/robots.txt') };
    return GET(context as unknown as Parameters<typeof GET>[0]) as Promise<Response>;
}

test('renderRobotsTxt: on every theme, each of the six prefixes is closed under `User-agent: *`, and only that one', () => {
    assert.ok(antiFootprintTemplates().length >= 4);
    for (const theme of antiFootprintTemplates()) {
        const template = getAntiFootprint(theme).robotsTxt;
        for (const sitePrefix of AFFILIATE_PROXY_PREFIXES) {
            const body = renderRobotsTxt({ template, sitemapUrl: SITEMAP_URL, sitePrefix });
            const rules = wildcardGroupRules(body);
            const closed = rules.filter((rule) => AFFILIATE_PROXY_PREFIXES.some((p) => rule === `Disallow: /${p}/`));

            // The other prefixes stay out: six shared lines would tie the fleet together.
            assert.deepEqual(closed, [`Disallow: /${sitePrefix}/`], `${theme}/${sitePrefix}`);
        }
    }
});

test('renderRobotsTxt: the theme template is kept whole, only the Disallow line is added', () => {
    for (const theme of antiFootprintTemplates()) {
        const template = getAntiFootprint(theme).robotsTxt;
        const body = renderRobotsTxt({ template, sitemapUrl: SITEMAP_URL, sitePrefix: 'info' });
        const withoutAdded = body.split('\n').filter((line) => line !== 'Disallow: /info/').join('\n');

        assert.equal(withoutAdded, template.replaceAll('{sitemap_url}', SITEMAP_URL), theme);
        assert.ok(body.includes(`Sitemap: ${SITEMAP_URL}`), theme);
        assert.ok(!body.includes('{sitemap_url}'), theme);
    }
});

test('renderRobotsTxt: exact output on two themes', () => {
    const args = { sitemapUrl: SITEMAP_URL, sitePrefix: 'details' };

    assert.equal(
        renderRobotsTxt({ ...args, template: getAntiFootprint('basic').robotsTxt }),
        `User-agent: *\nDisallow: /details/\nSitemap: ${SITEMAP_URL}\n`,
    );
    assert.equal(
        renderRobotsTxt({ ...args, template: getAntiFootprint('wp-classic').robotsTxt }),
        `User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\nDisallow: /details/\n\nSitemap: ${SITEMAP_URL}\n`,
    );
});

test('addRuleForAllAgents: keeps the line ending, and never loses the rule', () => {
    assert.equal(
        addRuleForAllAgents('User-agent: *\r\nDisallow: /a/\r\n\r\nSitemap: https://x.test/sitemap.xml\r\n', 'Disallow: /go/'),
        'User-agent: *\r\nDisallow: /a/\r\nDisallow: /go/\r\n\r\nSitemap: https://x.test/sitemap.xml\r\n',
    );
    // No `*` group at all: one is appended.
    assert.equal(
        addRuleForAllAgents('Sitemap: https://x.test/sitemap.xml\n', 'Disallow: /go/'),
        'Sitemap: https://x.test/sitemap.xml\n\nUser-agent: *\nDisallow: /go/\n',
    );
});

test('GET /robots.txt: served for each theme with the website prefix closed, and no other', async () => {
    for (const theme of antiFootprintTemplates()) {
        for (const prefix of AFFILIATE_PROXY_PREFIXES) {
            const response = await serveRobotsTxt({
                website: { template: theme },
                experiments: { link_proxy_path: prefix },
            });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8');

            const body = await response.text();
            assert.ok(wildcardGroupRules(body).includes(`Disallow: /${prefix}/`), `${theme}/${prefix}`);
            assert.ok(body.includes('Sitemap: https://site-a.test/sitemap.xml'), `${theme}/${prefix}`);
            for (const other of AFFILIATE_PROXY_PREFIXES.filter((p) => p !== prefix)) {
                assert.ok(!body.includes(`Disallow: /${other}/`), `${theme}/${prefix}: /${other}/ is not listed`);
            }
        }
    }
});

test('GET /robots.txt: a website with no template falls back to basic, prefix closed', async () => {
    const response = await serveRobotsTxt({ website: { template: null }, experiments: { link_proxy_path: 'out' } });
    assert.ok((await response.text()).startsWith('User-agent: *\nDisallow: /out/\n'));
});

test('GET /robots.txt: a tenant without experiments answers 200 with the default prefix closed', async () => {
    const response = await serveRobotsTxt({ website: { template: 'wp-classic' } });
    assert.equal(response.status, 200);
    assert.ok(wildcardGroupRules(await response.text()).includes('Disallow: /go/'));
});

test('GET /robots.txt: an empty prefix does not drop the Disallow', async () => {
    const response = await serveRobotsTxt({ website: { template: 'basic' }, experiments: { link_proxy_path: '' } });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(wildcardGroupRules(body).includes('Disallow: /go/'), body);
    assert.ok(!body.includes('Disallow: //'), body);
});

test('GET /robots.txt: 404 without a tenant', async () => {
    assert.equal((await serveRobotsTxt(undefined)).status, 404);
});
