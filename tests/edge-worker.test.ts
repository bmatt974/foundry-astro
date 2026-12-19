/**
 * The worker of an edge deployment (src/edge/worker.ts): it answers
 * the affiliate redirect, the contact form and the newsletter, and
 * hands every other path back to the static files.
 *
 * The points that are specific to it, beyond what the tests of each
 * module already hold:
 *   - the link map is read through the deployment's own files, never
 *     through the public network;
 *   - a click is redirected whatever happens to the receiving end;
 *   - the settings are read when a request comes, not when the module
 *     loads, so nothing of them can be in the bundle.
 *
 * Run: `npm test`.
 */
import { afterEach, beforeEach, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { __resetLinkMapCache } from '../src/lib/affiliate.ts';
import { __resetContactRateLimits } from '../src/lib/contact-form.ts';
import { __resetNewsletterRateLimits } from '../src/lib/newsletter.ts';
import { __resetSearchMapCache } from '../src/lib/search-map.ts';
import { TOKEN, postedForm } from './support/posted-form.ts';
import worker, { handleEdgeRequest, type EdgeEnv } from '../src/edge/worker.ts';

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const LINK_MAP = {
    version: 2,
    site: { slug: 'site-a', id: 7 },
    links: { abc123: { default: { account_id: 1, url: 'https://partner.example/offer?sub={subid}' } } },
};

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const SETTINGS = ['FOUNDRY_EVENTS_URL', 'FOUNDRY_API_URL', 'FOUNDRY_CONTACT_SECRET', 'TRUSTED_CLIENT_IP_HEADER', 'WEBSITE_TEMPLATE'] as const;
const savedSettings = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));

interface World {
    env: EdgeEnv;
    ctx: { waitUntil(promise: Promise<unknown>): void };
    /** Paths asked of the deployment's own files. */
    assetRequests: string[];
    /** Every request that left for the network. */
    networkRequests: { url: string; init?: RequestInit }[];
    /** What was handed to `waitUntil`. */
    pending: Promise<unknown>[];
    warnings: string[];
}

function world(network: (url: string, init?: RequestInit) => Response | Promise<Response>): World {
    const created: World = {
        assetRequests: [],
        networkRequests: [],
        pending: [],
        warnings: [],
        env: {
            ASSETS: {
                async fetch(request: Request): Promise<Response> {
                    const { pathname } = new URL(request.url);
                    created.assetRequests.push(pathname);
                    if (pathname === '/_data/links.json') {
                        return new Response(JSON.stringify(LINK_MAP), { status: 200 });
                    }
                    if (pathname === '/presentation/') {
                        return new Response('<html>page</html>', { status: 200 });
                    }
                    return new Response('<html>not found</html>', { status: 404 });
                },
            },
        },
        ctx: { waitUntil: (promise) => { created.pending.push(promise); } },
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        created.networkRequests.push({ url: String(input), init });
        return network(String(input), init);
    }) as typeof fetch;
    console.warn = (...args: unknown[]) => { created.warnings.push(args.join(' ')); };

    return created;
}

function get(path: string, headers: Record<string, string> = {}): Request {
    return new Request(`https://site-a.example${path}`, { headers: { 'user-agent': BROWSER_UA, ...headers } });
}

beforeEach(() => {
    __resetLinkMapCache();
    __resetSearchMapCache();
    __resetContactRateLimits();
    __resetNewsletterRateLimits();
    for (const name of SETTINGS) {
        delete process.env[name];
    }
    process.env.WEBSITE_TEMPLATE = 'wp-classic';
});

afterEach(() => {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
    for (const name of SETTINGS) {
        if (savedSettings[name] === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = savedSettings[name];
        }
    }
});

test('the default export is the handler the runtime calls', () => {
    assert.equal(worker.fetch, handleEdgeRequest);
});

test('a page, and any path the worker does not own, is handed back to the static files', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });

    const page = await handleEdgeRequest(get('/presentation/'), w.env, w.ctx);
    assert.equal(page.status, 200);

    const missing = await handleEdgeRequest(get('/wp-login.php'), w.env, w.ctx);
    assert.equal(missing.status, 404, 'the 404 page of the deployment, not an answer of the worker');

    assert.deepEqual(w.assetRequests, ['/presentation/', '/wp-login.php']);
    assert.equal(w.networkRequests.length, 0);
});

test('a click: the link map is read from the deployment itself and the beacon goes to the events address', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    const w = world(() => new Response(null, { status: 204 }));

    const response = await handleEdgeRequest(get('/go/abc123?p=cta', { 'cf-ipcountry': 'FR' }), w.env, w.ctx);

    assert.equal(response.status, 302);
    const location = response.headers.get('location') ?? '';
    assert.match(location, /^https:\/\/partner\.example\/offer\?sub=[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');

    assert.deepEqual(w.assetRequests, ['/_data/links.json'], 'read through the binding');
    assert.equal(w.pending.length, 1, 'the beacon is kept alive after the answer');
    await Promise.all(w.pending);

    assert.equal(w.networkRequests.length, 1, 'the beacon is the only request on the network');
    assert.equal(w.networkRequests[0].url, 'https://relay.example/in/clicks');
    const beacon = JSON.parse(String(w.networkRequests[0].init?.body));
    assert.equal(beacon.code, 'abc123');
    assert.equal(beacon.website_id, 7);
    assert.equal(beacon.country, 'FR');
    assert.equal(location.endsWith(beacon.click_id), true, 'one id, in the partner URL and in the beacon');
});

test('a click is redirected when the receiving end is unreachable: the count is lost, the visitor is not', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    const w = world(() => { throw new TypeError('fetch failed'); });

    const response = await handleEdgeRequest(get('/go/abc123'), w.env, w.ctx);

    assert.equal(response.status, 302);
    assert.match(response.headers.get('location') ?? '', /^https:\/\/partner\.example\/offer\?sub=/);

    // The promise handed to the runtime settles: a rejection there would be an unhandled one.
    await assert.doesNotReject(Promise.all(w.pending));
    assert.equal(w.warnings.length, 1);
    assert.match(w.warnings[0], /beacon not delivered/);
    assert.equal(w.warnings[0].includes('relay.example'), false, 'the log names no address');
});

test('a click is redirected when no events address is configured at all: no beacon is attempted', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });

    const response = await handleEdgeRequest(get('/go/abc123'), w.env, w.ctx);

    assert.equal(response.status, 302);
    assert.equal(w.networkRequests.length, 0);
    assert.equal(w.pending.length, 0);
});

test('a declared crawler on a click path is refused before anything is read', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });

    const response = await handleEdgeRequest(
        get('/go/abc123', { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }),
        w.env,
        w.ctx,
    );

    assert.equal(response.status, 403);
    assert.deepEqual(w.assetRequests, []);
});

test('the contact form is answered by the worker with the secret read at request time', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });
    const asked = `comment_form=${postedForm('wp-classic', 'contact').fields.comment_form}`;

    // No secret yet: the module was loaded long ago and still says "not configured".
    const before = await handleEdgeRequest(get(`/wp-json/contact-form-7/v1/contact-forms/5/feedback?${asked}`), w.env, w.ctx);
    assert.equal(before.status, 503);

    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const after = await handleEdgeRequest(get(`/wp-json/contact-form-7/v1/contact-forms/5/feedback?${asked}`), w.env, w.ctx);
    assert.equal(after.status, 200);
    assert.match(((await after.json()) as { data: { time: string } }).data.time, /^[a-f0-9]{100,}$/);

    assert.deepEqual(w.assetRequests, [], 'never handed to the static files');
});

test('the newsletter path is answered by the worker, not by the static files', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });

    const response = await handleEdgeRequest(get('/newsletter-signup?k=x'), w.env, w.ctx);

    assert.match(await response.text(), /wp-die-message/, 'a page of the theme, not a file');
    assert.deepEqual(w.assetRequests, []);
});

test('a click is redirected when the receiving end answers an error, and the lost count is logged', async () => {
    for (const status of [401, 429, 500, 503]) {
        __resetLinkMapCache();
        process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
        const w = world(() => new Response('{"message":"no"}', { status }));

        const response = await handleEdgeRequest(get('/go/abc123', { 'cf-connecting-ip': '203.0.113.7' }), w.env, w.ctx);

        assert.equal(response.status, 302, `HTTP ${status}`);
        await assert.doesNotReject(Promise.all(w.pending));
        assert.equal(w.warnings.length, 1, `HTTP ${status} is not a delivered beacon`);
        assert.match(w.warnings[0], new RegExp(`beacon not delivered for code abc123 \\(HTTP ${status}\\)`));
        assert.equal(w.warnings[0].includes('relay.example'), false, 'the log names no address');
        assert.equal(w.warnings[0].includes('203.0.113.7'), false, 'and nothing of the visitor');
    }
});

test('a delivered beacon logs nothing', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    const w = world(() => new Response('{"status":"stored"}', { status: 201 }));

    await handleEdgeRequest(get('/go/abc123'), w.env, w.ctx);
    await Promise.all(w.pending);

    assert.deepEqual(w.warnings, []);
});

test('a click path with a trailing slash is answered by the worker like the Node middleware does', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });

    const response = await handleEdgeRequest(get('/go/abc123/'), w.env, w.ctx);

    assert.equal(response.status, 302);
    assert.match(response.headers.get('location') ?? '', /^https:\/\/partner\.example\/offer\?sub=/);
});

test('a path under a redirect prefix that is not a click goes back to the static files', async () => {
    const w = world(() => { throw new Error('nothing leaves for the network'); });

    const response = await handleEdgeRequest(get('/go/abc123/more'), w.env, w.ctx);

    assert.equal(response.status, 404);
    assert.deepEqual(w.assetRequests, ['/go/abc123/more']);
});

test('form paths with a trailing slash are answered by the worker, never by the static files', async () => {
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => { throw new Error('nothing leaves for the network'); });
    const asked = `comment_form=${postedForm('wp-classic', 'contact').fields.comment_form}`;

    const contact = await handleEdgeRequest(get(`/wp-json/contact-form-7/v1/contact-forms/5/feedback/?${asked}`), w.env, w.ctx);
    assert.equal(contact.status, 200);

    const newsletter = await handleEdgeRequest(get('/wp-admin/admin-post.php/?subscriber_form=x'), w.env, w.ctx);
    assert.equal(newsletter.status, 400);

    assert.deepEqual(w.assetRequests, []);
});

function postForm(path: string, fields: Record<string, string>, headers: Record<string, string> = {}): Request {
    return new Request(`https://site-a.example${path}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            origin: 'https://site-a.example',
            'user-agent': BROWSER_UA,
            'cf-connecting-ip': '203.0.113.7',
            ...headers,
        },
        body: new URLSearchParams(fields),
    });
}

/** The header the theme's script sends. */
const SCRIPTED = { 'x-requested-with': 'XMLHttpRequest' };
const CONTACT_FIELDS = postedForm('wp-classic', 'contact').fields;

test('a contact message is forwarded by the worker to the events address, with the secret and the visitor address of the edge', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    process.env.TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';
    const w = world(() => new Response('{"status":"stored"}', { status: 200 }));

    const response = await handleEdgeRequest(postForm('/wp-json/contact-form-7/v1/contact-forms/5/feedback', CONTACT_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { success: boolean }).success, true);
    assert.equal(w.networkRequests.length, 1);
    assert.equal(w.networkRequests[0].url, 'https://relay.example/in/contact-messages');
    const headers = w.networkRequests[0].init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer test-secret-not-a-real-one');
    assert.equal(JSON.parse(String(w.networkRequests[0].init?.body)).ip, '203.0.113.7');
    assert.deepEqual(w.assetRequests, []);
});

test('a form whose forwarding is answered by a redirect is not stored: the 3xx is neither followed nor a confirmation', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/login' } }));

    const response = await handleEdgeRequest(postForm('/wp-json/contact-form-7/v1/contact-forms/5/feedback', CONTACT_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.equal(response.status, 502);
    assert.equal(((await response.json()) as { success: boolean }).success, false);
    assert.equal(w.networkRequests.length, 1, 'the redirect target is never requested');
    assert.equal(w.networkRequests[0].init?.redirect, 'manual');
    assert.equal(response.headers.get('location'), null);
});

test('a form posted while the receiving end is unreachable answers an error of the worker, not a stored message', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => { throw new TypeError('fetch failed'); });

    const response = await handleEdgeRequest(postForm('/wp-json/contact-form-7/v1/contact-forms/5/feedback', CONTACT_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.ok(response.status >= 500);
    assert.equal(((await response.json()) as { success: boolean }).success, false);
});

const SIGNUP_FIELDS = postedForm('wp-classic', 'newsletter', { page: '/fr/colisee' }).fields;

test('a newsletter sign-up is forwarded by the worker to the events address and confirmed only when stored', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    process.env.TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';
    const w = world(() => new Response('{"status":"stored"}', { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await handleEdgeRequest(postForm('/wp-admin/admin-post.php', SIGNUP_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { success: boolean }).success, true);
    assert.equal(w.networkRequests.length, 1);
    assert.equal(w.networkRequests[0].url, 'https://relay.example/in/newsletter/subscriptions');
    assert.equal(w.networkRequests[0].init?.redirect, 'manual');
    const headers = w.networkRequests[0].init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer test-secret-not-a-real-one');
    const sent = JSON.parse(String(w.networkRequests[0].init?.body));
    assert.equal(sent.ip, '203.0.113.7');
    assert.equal(sent.host, 'site-a.example');
    assert.deepEqual(w.assetRequests, [], 'never handed to the static files');
});

test('a newsletter sign-up posted on the trailing-slash path is answered the same way', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => new Response('{"status":"stored"}', { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await handleEdgeRequest(postForm('/wp-admin/admin-post.php/', SIGNUP_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.equal(response.status, 200);
    assert.deepEqual(w.assetRequests, []);
});

test('a newsletter sign-up whose forwarding is answered by a redirect is not stored: the 3xx is not followed', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/login' } }));

    const response = await handleEdgeRequest(postForm('/wp-admin/admin-post.php', SIGNUP_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.equal(response.status, 502);
    assert.equal(((await response.json()) as { success: boolean }).success, false);
    assert.equal(w.networkRequests.length, 1, 'the redirect target is never requested');
    assert.equal(w.networkRequests[0].init?.redirect, 'manual');
    assert.equal(response.headers.get('location'), null);
});

test('a newsletter sign-up posted while the receiving end is unreachable is not confirmed', async () => {
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => { throw new TypeError('fetch failed'); });

    const response = await handleEdgeRequest(postForm('/wp-admin/admin-post.php', SIGNUP_FIELDS, SCRIPTED), w.env, w.ctx);

    assert.ok(response.status >= 500);
    assert.equal(((await response.json()) as { success: boolean }).success, false);
});

test('a theme whose forms post to their own page: the post is answered, the page itself stays a file', async () => {
    process.env.WEBSITE_TEMPLATE = 'drupal-bartik';
    process.env.FOUNDRY_EVENTS_URL = 'https://relay.example/in';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    const w = world(() => new Response('{"status":"stored"}', { status: 200 }));

    assert.equal((await handleEdgeRequest(get('/presentation/'), w.env, w.ctx)).status, 200);
    assert.deepEqual(w.assetRequests, ['/presentation/']);

    const { action, fields } = postedForm('drupal-bartik', 'contact', { page: '/presentation/' });
    const sent = await handleEdgeRequest(postForm(action, fields), w.env, w.ctx);
    assert.equal(sent.status, 303);
    assert.match(sent.headers.get('location')!, /^\/presentation\/\?message=/);

    const confirmation = await handleEdgeRequest(get(sent.headers.get('location')!), w.env, w.ctx);
    assert.match(await confirmation.text(), /messages--status/);
    assert.deepEqual(w.assetRequests, ['/presentation/'], 'neither was handed to the files');

    const sealed = JSON.parse(String(w.networkRequests[0].init?.body));
    assert.deepEqual([sealed.token, sealed.page, sealed.locale], [TOKEN, '/presentation/', 'fr']);
});
