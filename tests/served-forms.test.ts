/**
 * What a visitor can fetch from a BUILT website, one per theme: the
 * real build runs against a stand-in for the CMS, and the bytes it
 * leaves in `client/` (HTML, the hashed files of `/_astro/`, styles)
 * are compared between themes. Slower than the rest (one build per
 * theme), because only a build says what is really served.
 *
 * Run: `npm test`.
 */
import { after, before, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pinnedTemplate, resolveBuildTemplate } from '../src/lib/build-template.ts';
import { recordBuildTemplate } from '../src/lib/build-routes.ts';
import { formFailures, formTreeFailures } from '../src/lib/forms/tree-guard.ts';
import { hostnameOf, startCms } from './support/cms.ts';
import { postedForm } from './support/posted-form.ts';

const THEMES = ['basic', 'wp-classic', 'drupal-bartik', 'bootstrap-classic'] as const;
type Theme = (typeof THEMES)[number];
const ROOT = path.join(import.meta.dirname, '..');
const THEMES_DIR = path.join(ROOT, 'src', 'themes');
const FORM_SCRIPTS: Record<Theme, string> = { basic: 'forms.js', 'wp-classic': 'comment-form.js', 'drupal-bartik': 'contact.js', 'bootstrap-classic': 'validate.js' };

/** Path in `client/` => content, per theme. */
const served = {} as Record<Theme, Map<string, string>>;
let cms: Awaited<ReturnType<typeof startCms>>;

const distOf = (theme: string): string => path.join(ROOT, 'dist', hostnameOf(theme));

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, {
            cwd: ROOT,
            env: {
                ...process.env,
                PATH: `${path.join(ROOT, 'node_modules', '.bin')}${path.delimiter}${process.env.PATH}`,
                FOUNDRY_API_URL: cms.apiUrl, FOUNDRY_PREVIEW_TOKEN: '', WEBSITE_BUILD_HOSTNAME: '', NODE_TEST_CONTEXT: '',
                ...env,
            },
        });
        let output = '';
        child.stdout.on('data', (chunk) => { output += chunk; });
        child.stderr.on('data', (chunk) => { output += chunk; });
        child.on('close', (code) => resolve({ code, output }));
    });
}

before(async () => {
    cms = await startCms();
    for (const theme of THEMES) {
        const { code, output } = await run(['scripts/build-site.mjs', hostnameOf(theme)]);
        assert.equal(code, 0, `${theme}:\n${output.slice(-3000)}`);
        const client = path.join(distOf(theme), 'client');
        served[theme] = new Map(fs.readdirSync(client, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => path.join(entry.parentPath, entry.name))
            .map((file) => [path.relative(client, file), fs.readFileSync(file, 'latin1')]));
    }
});
after(() => {
    cms.close();
    for (const theme of THEMES) {
        fs.rmSync(distOf(theme), { recursive: true, force: true });
    }
});

const page = (theme: Theme): string => served[theme].get(path.join('fr', 'contact', 'index.html'))!;
const formScript = (theme: Theme): string => {
    const source = fs.readFileSync(path.join(THEMES_DIR, theme, 'scripts', FORM_SCRIPTS[theme]), 'latin1');
    const found = [...served[theme]].filter(([, content]) => content === source);
    assert.equal(found.length, 1, `${theme} serves its form script once`);
    assert.ok(page(theme).includes(`src="/${found[0][0]}"`), 'and the page loads it');

    return found[0][1];
};

/** Every run of `length` characters of a text, spacing aside. */
function runs(text: string, length: number): Set<string> {
    const flat = text.replace(/\s+/g, ' ');
    return new Set(Array.from({ length: Math.max(0, flat.length - length + 1) }, (_, start) => flat.slice(start, start + length)));
}

test('a website serves the form script of its own theme, and nothing of another theme\'s', () => {
    for (const theme of THEMES) {
        formScript(theme);
        const all = [...served[theme].values()].join('\n');
        for (const other of THEMES.filter((name) => name !== theme)) {
            for (const name of fs.readdirSync(path.join(THEMES_DIR, other, 'scripts'))) {
                assert.equal(all.includes(fs.readFileSync(path.join(THEMES_DIR, other, 'scripts', name), 'latin1')), false, `${theme} serves ${other}/${name}`);
            }
        }
    }
});

/** Copied from `public/` into every website, whatever its theme and whether or not a page loads it: not the forms', and known. */
const isPublicFile = (file: string): boolean => fs.existsSync(path.join(ROOT, 'public', file));
/** Style of the shared offer link component, printed on every page: not the forms' either, and known. */
const isOfferLinkStyle = (body: string): boolean => body.startsWith('.offer-link-card[');

test('no script or style file, hashed ones included, is served byte for byte by two themes', () => {
    const owners = new Map<string, string>();
    for (const theme of THEMES) {
        for (const [file, content] of served[theme]) {
            if (!/\.(?:js|css)$/.test(file) || isPublicFile(file)) {
                continue;
            }
            assert.equal(owners.get(content), undefined, `${theme}/${file} is ${owners.get(content)}`);
            owners.set(content, `${theme}/${file}`);
        }
    }
});

test('no inline script or style of the page is served by two themes', () => {
    const owners = new Map<string, string>();
    for (const theme of THEMES) {
        const blocks = [...page(theme).matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/g)]
            .filter(([, , attributes, body]) => !/ld\+json/.test(attributes) && body.trim() !== '' && !isOfferLinkStyle(body.trim()))
            .map(([, , , body]) => body.trim());
        for (const body of new Set(blocks)) {
            assert.equal(owners.get(body), undefined, `${theme} and ${owners.get(body)}: ${body.slice(0, 120)}`);
            owners.set(body, theme);
        }
    }
});

test('the served form scripts share no long run of characters', () => {
    for (const [index, theme] of THEMES.entries()) {
        for (const other of THEMES.slice(index + 1)) {
            const theirs = runs(formScript(other), 45);
            const shared = [...runs(formScript(theme), 45)].filter((text) => theirs.has(text));
            assert.deepEqual(shared.slice(0, 1), [], `${theme} and ${other}`);
        }
    }
});

test('Drupal\'s messages region is in the layout, empty and hidden; no other theme has one', () => {
    for (const theme of THEMES) {
        const regions = page(theme).match(/<div data-drupal-messages-fallback[^>]*>[^<]*<\/div>/g) ?? [];
        assert.deepEqual(regions, theme === 'drupal-bartik' ? ['<div data-drupal-messages-fallback class="hidden"></div>'] : []);
    }
});

test('the served rules that style the forms are each theme\'s own', () => {
    const owners = new Map<string, string>();
    for (const theme of THEMES) {
        const forms = (page(theme).match(/<form\b[^>]*method="post"[\s\S]*?<\/form>/g) ?? []).join('');
        const classes = new Set([...forms.matchAll(/class="([^"]+)"/g)].flatMap(([, names]) => names.split(/\s+/)));
        const linked = [...served[theme]].filter(([file]) => file.endsWith('.css') && page(theme).includes(`href="/${file}`)).map(([, content]) => content);
        const css = [...linked, ...[...page(theme).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(([, body]) => body)].join('\n');
        const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
            .filter(([, selector]) => [...selector.matchAll(/\.((?:\\.|[\w-])+)/g)].some(([, name]) => classes.has(name.replace(/\\/g, ''))))
            .map(([rule]) => rule.replace(/\s+/g, ' ').trim());
        assert.ok(rules.length > 0, `${theme} styles its forms`);
        for (const rule of new Set(rules)) {
            assert.equal(owners.get(rule), undefined, `${theme} and ${owners.get(rule)}: ${rule}`);
            owners.set(rule, theme);
        }
    }
});

test('form guard: a tree whose forms post where nothing answers is refused, and so is one that serves another theme', async () => {
    for (const theme of THEMES) {
        assert.deepEqual(formTreeFailures(path.join(distOf(theme), 'client'), theme, THEMES_DIR), []);
    }

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-'));
    const client = path.join(root, 'client');
    const guard = (): Promise<{ code: number | null; output: string }> => run(['--experimental-strip-types', 'scripts/check-forms.ts', client]);
    try {
        fs.cpSync(path.join(distOf('wp-classic'), 'client'), client, { recursive: true });
        // A tree kept from before: its forms post to the old addresses, and it names no theme.
        const unnamed = await guard();
        assert.equal(unnamed.code, 1);
        assert.match(unnamed.output, /BUILD REFUSED[\s\S]*build the website again/);

        recordBuildTemplate(root, 'wp-classic');
        assert.equal((await guard()).code, 0);

        const file = path.join(client, 'fr', 'contact', 'index.html');
        fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace(/action="[^"]*feedback"/, 'action="/send-message"'));
        const stale = await guard();
        assert.equal(stale.code, 1);
        assert.match(stale.output, /\/fr\/contact: a form posts to \/send-message/);

        fs.cpSync(path.join(distOf('wp-classic'), 'client', 'fr'), path.join(client, 'fr'), { recursive: true });
        fs.copyFileSync(path.join(THEMES_DIR, 'basic', 'scripts', 'forms.js'), path.join(client, '_astro', 'forms.abc.js'));
        assert.match((await guard()).output, /_astro\/forms\.abc\.js: the script basic\/scripts\/forms\.js/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('form guard: every spelling of a form is read, and a form on its own page only there', () => {
    assert.deepEqual(formFailures('<FORM method=post action=/send-message>', '/fr/contact', 'basic').length, 1);
    assert.deepEqual(formFailures('<form method="post">', '/fr/contact', 'basic').length, 1, 'no address at all');
    assert.deepEqual(formFailures('<form action="/search">', '/fr/contact', 'basic'), []);
    assert.deepEqual(formFailures('<form method="post" action="/fr/contact/">', '/fr/contact', 'drupal-bartik'), []);
    assert.deepEqual(formFailures('<form method="post" action="/fr/other">', '/fr/contact', 'drupal-bartik').length, 1);
    assert.deepEqual(formFailures('<form method="post" action="https://elsewhere.example/api/contact">', '/', 'basic').length, 1);
});

test('build theme: one theme per website, and no build when the CMS does not say which', async () => {
    assert.equal(await resolveBuildTemplate(hostnameOf('wp-classic'), cms.apiUrl), 'wp-classic');
    assert.deepEqual([pinnedTemplate(null), pinnedTemplate('unknown'), pinnedTemplate('drupal-bartik')], ['basic', 'basic', 'drupal-bartik']);
    await assert.rejects(resolveBuildTemplate('nobody.example', cms.apiUrl), /HTTP 404/);
    await assert.rejects(resolveBuildTemplate('nobody.example', 'http://127.0.0.1:1/api/v1'), /would ship every theme/);
});

async function freePort(): Promise<number> {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address() as AddressInfo;
    probe.close();
    await once(probe, 'close');

    return port;
}

test('a server that answers every website hears a form from its own page, and not one from another website', async () => {
    const root = distOf('every-website');
    const build = await run(['node_modules/astro/bin/astro.mjs', 'build'], { WEBSITE_BUILD_HOSTNAME: path.basename(root), FOUNDRY_PREVIEW_TOKEN: 'preview' });
    assert.equal(build.code, 0, build.output.slice(-3000));
    const port = await freePort();
    const server = spawn(process.execPath, [path.join(root, 'server', 'entry.mjs')], {
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), FOUNDRY_API_URL: cms.apiUrl, FOUNDRY_CONTACT_SECRET: '', NODE_TEST_CONTEXT: '' },
    });
    const post = (theme: Theme, headers: Record<string, string>): Promise<number> => new Promise((resolve, reject) => {
        const { action, fields } = postedForm(theme, 'contact');
        const request = http.request({
            host: '127.0.0.1', port, path: action, method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', host: hostnameOf(theme), ...headers },
        }, (response) => {
            response.resume();
            resolve(response.statusCode!);
        });
        request.on('error', reject);
        request.end(new URLSearchParams(fields).toString());
    });
    try {
        await Promise.race([
            once(server.stdout, 'data'),
            once(server, 'exit').then(() => { throw new Error('the server did not start'); }),
        ]);
        for (const theme of THEMES) {
            // 503: this server holds no relay secret. The form was read, which is the point.
            assert.equal(await post(theme, { origin: `http://${hostnameOf(theme)}` }), 503, theme);
            assert.equal(await post(theme, { origin: `https://${hostnameOf(theme)}`, 'x-forwarded-proto': 'https' }), 503, `${theme} behind a proxy that ends TLS`);
            assert.equal(await post(theme, { origin: 'https://evil.example' }), 403, theme);
            // Astro 7 lets a post through that says nothing of where it comes from, as
            // `isForeignOrigin` does: the form's token and honeypot are what judge it.
            assert.equal(await post(theme, {}), 503, `${theme} without Origin or Sec-Fetch-Site`);
            assert.equal(await post(theme, { 'sec-fetch-site': 'cross-site' }), 403, `${theme} from a browser that says cross-site`);
            // The website stays the one `Host` names, or this post would look foreign and be refused.
            assert.equal(await post(theme, { origin: `http://${hostnameOf(theme)}`, 'x-forwarded-host': 'nobody.example' }), 503, `${theme} with a forwarded host`);
        }
    } finally {
        server.kill();
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('served styles name no build tool, and keep media queries every browser reads', () => {
    for (const theme of THEMES) {
        const styles = [...page(theme).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(([, body]) => body).join('\n');
        assert.doesNotMatch(styles, /\/\*!/, `${theme} prints a licence comment`);
        assert.doesNotMatch(styles, /@media[^{]*[<>]=?/, `${theme} uses the range syntax`);
    }
});
