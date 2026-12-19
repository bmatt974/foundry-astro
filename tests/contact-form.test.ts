/**
 * Server side of the contact form (lib/contact-form.ts), driven with a
 * mocked fetch standing in for the Foundry collector. What is pinned:
 * the visitor is told "sent" ONLY on Foundry's explicit answer for
 * this message, the message is forwarded with the shared secret and
 * never without it, the sender is an address the visitor does not
 * write, the body is never read past its limit, and the timing stamp
 * has the shape the API verifies.
 *
 * Every address below is made up.
 *
 * Run: `npm test`.
 */
import { test, beforeEach, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { trustedClientAddress } from '../src/lib/client-address.ts';
import {
    __resetContactRateLimits,
    createRateLimiter,
    handleContactRequest,
    isReceiptValid,
    issueReceipt,
    issueStamp,
    readBodyCapped,
    resolveCollectorUrl,
    safeReturnPath,
} from '../src/lib/contact-form.ts';
import { CONTACT_FORM_PATHS, contactRouteIncludes, matchContactPath } from '../src/lib/contact-paths.ts';

const SECRET = 'test-secret-not-a-real-one';
const TOKEN = `f1.42.1797156000.${'a'.repeat(64)}`;
const realFetch = globalThis.fetch;

interface Forwarded {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
}

let forwarded: Forwarded[] = [];

function mockCollector(respond: () => Response | Promise<Response>): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        forwarded.push({
            url: String(input),
            headers: init?.headers as Record<string, string>,
            body: JSON.parse(String(init?.body)),
        });
        return respond();
    }) as typeof fetch;
}

function post(fields: Record<string, string> = {}, headers: Record<string, string> = {}, path = '/send-message'): Promise<Response> {
    const body = new URLSearchParams({
        token: TOKEN,
        stamp: '',
        page: '/fr/contact',
        locale: 'fr',
        name: 'Jane Visitor',
        email: 'visitor@placeholder.invalid',
        subject: 'general',
        message: 'Is the price still right?',
        fq_a7: '',
        ...fields,
    });
    const url = new URL(`https://rome-billets.example${path}`);

    return handleContactRequest({
        request: new Request(url, {
            method: 'POST',
            headers: {
                'content-type': 'application/x-www-form-urlencoded',
                origin: 'https://rome-billets.example',
                'user-agent': 'TestBrowser/1.0',
                'cf-ipcountry': 'FR',
                'cf-connecting-ip': '203.0.113.7',
                ...headers,
            },
            body,
        }),
        url,
        clientAddress: '203.0.113.7',
    });
}

const STORED = (): Response => new Response(JSON.stringify({ status: 'stored' }), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
    forwarded = [];
    __resetContactRateLimits();
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1/';
    process.env.FOUNDRY_CONTACT_SECRET = SECRET;
    // This deployment's edge is Cloudflare: its header is the visitor.
    process.env.TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';
    mockCollector(STORED);
});

afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.FOUNDRY_API_URL;
    delete process.env.FOUNDRY_CONTACT_SECRET;
    delete process.env.TRUSTED_CLIENT_IP_HEADER;
});

const NOT_SENT = /role="alert"/;

test('paths: the root-level allow-list matches exactly one segment', () => {
    for (const path of CONTACT_FORM_PATHS) {
        assert.equal(matchContactPath(`/${path}`), true);
        assert.equal(matchContactPath(`/${path}/`), true);
        assert.equal(matchContactPath(`/fr/${path}`), false, 'root level only');
        assert.equal(matchContactPath(`/${path}/extra`), false);
    }
    assert.equal(matchContactPath('/contact'), false, 'the page itself is not the handler');
    assert.equal(matchContactPath('/'), false);
    assert.deepEqual(contactRouteIncludes(), CONTACT_FORM_PATHS.flatMap((path) => [`/${path}`, `/${path}/`]), "both spellings the matcher accepts");
});

test('post: the message is forwarded with the secret and the address the edge vouches for', async () => {
    await post();

    assert.equal(forwarded.length, 1);
    const [call] = forwarded;
    assert.equal(call.url, 'https://foundry.example/api/v1/events/contact-messages', 'same base URL as the click collector');
    assert.equal(call.headers.Authorization, `Bearer ${SECRET}`);
    assert.deepEqual(call.body, {
        token: TOKEN,
        stamp: null,
        host: 'rome-billets.example',
        locale: 'fr',
        page: '/fr/contact',
        country: 'FR',
        user_agent: 'TestBrowser/1.0',
        ip: '203.0.113.7',
        fields: {
            name: 'Jane Visitor',
            email: 'visitor@placeholder.invalid',
            subject: 'general',
            message: 'Is the price still right?',
            fq_a7: '',
        },
    });
});

test('post: the secret is trimmed like the API trims its own', async () => {
    process.env.FOUNDRY_CONTACT_SECRET = `  ${SECRET}\n`;

    await post();

    assert.equal(forwarded[0].headers.Authorization, `Bearer ${SECRET}`);
    assert.match((await issueStamp(TOKEN, SECRET))!, /^s1\.42\./);
});

test('no script: a stored message redirects to a confirmation that only its receipt opens', async () => {
    const response = await post();

    assert.equal(response.status, 303, 'POST then GET: a reload does not resend');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const location = new URL(response.headers.get('location')!, 'https://rome-billets.example');
    assert.equal(location.pathname, '/send-message', 'the handler itself, not a fragment of a static page');
    assert.equal(location.hash, '');
    assert.equal(location.searchParams.get('p'), '/fr/contact');
    assert.equal(location.searchParams.get('l'), 'fr');

    const confirmation = await handleContactRequest({ request: new Request(location), url: location });
    assert.equal(confirmation.status, 200);
    assert.equal(confirmation.headers.get('cache-control'), 'no-store');
    assert.equal(confirmation.headers.get('x-robots-tag'), 'noindex');
    const html = await confirmation.text();
    assert.match(html, /<html lang="fr">/);
    assert.match(html, /role="status">Votre message a bien été envoyé\. Merci\.</);
    assert.match(html, /<a href="\/fr\/contact">Retour au site<\/a>/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(html, /@|mailto:|—/);
});

test('no script: nothing but a valid, recent receipt of that very page shows "sent"', async () => {
    const now = Date.UTC(2026, 11, 13, 10, 0, 0);
    const receipt = await issueReceipt('fr', '/fr/contact', SECRET, now);

    assert.equal(await isReceiptValid(receipt, 'fr', '/fr/contact', SECRET, now + 60_000), true);
    assert.equal(await isReceiptValid(receipt, 'fr', '/fr/contact', SECRET, now + 601_000), false, 'ten minutes, then it opens nothing');
    assert.equal(await isReceiptValid(receipt, 'fr', '/fr/contact', SECRET, now - 5_000), false);
    assert.equal(await isReceiptValid(receipt, 'en', '/fr/contact', SECRET, now), false, 'the locale is signed');
    assert.equal(await isReceiptValid(receipt, 'fr', '/elsewhere', SECRET, now), false, 'the return path is signed');
    assert.equal(await isReceiptValid(receipt, 'fr', '/fr/contact', 'another-secret', now), false);
    assert.equal(await isReceiptValid(`${receipt.slice(0, -1)}0`, 'fr', '/fr/contact', SECRET, now), receipt.endsWith('0'));
    assert.equal(await isReceiptValid(null, 'fr', '/fr/contact', SECRET, now), false);

    // A link anybody can write shows no confirmation: back to the page.
    for (const query of ['?r=forged&l=fr&p=/fr/contact', `?r=${receipt}&l=fr&p=/fr/contact`, '?r=']) {
        const url = new URL(`https://rome-billets.example/send-message${query}`);
        const response = await handleContactRequest({ request: new Request(url), url });
        assert.equal(response.status, 303, query);
        assert.doesNotMatch(await response.text(), /envoyé|sent/);
    }
});

test('post: the honeypot is forwarded as typed, whatever its name', async () => {
    await post({ fq_a7: '', kx_2b: 'filled by a bot' });

    assert.equal((forwarded[0].body.fields as Record<string, string>).kx_2b, 'filled by a bot');
});

for (const status of [401, 422, 429, 500, 503]) {
    test(`post: the visitor is not told "sent" when the API answers ${status}`, async () => {
        mockCollector(() => new Response(JSON.stringify({ reason: 'too_fast' }), { status }));

        const response = await post();

        assert.equal(response.status, status === 422 || status === 429 ? status : 502);
        assert.equal(response.headers.get('location'), null, 'no redirect to anything that could read as a confirmation');
        const html = await response.text();
        assert.match(html, NOT_SENT);
        assert.match(html, /Votre message n&#39;a pas pu être envoyé/);
        assert.match(html, /bouton de retour de votre navigateur/, 'the back button returns to the form with its text');
        assert.doesNotMatch(html, /too_fast/, 'the reason stays between the two servers');
    });
}

const NOT_A_CONFIRMATION: Array<[string, () => Response]> = [
    ['204 with no body', () => new Response(null, { status: 204 })],
    ['200 with an empty body', () => new Response('', { status: 200 })],
    ['200 with a web page (a proxy, a login form)', () => new Response('<html>Sign in</html>', { status: 200 })],
    ['200 with another JSON', () => new Response(JSON.stringify({ ok: true }), { status: 200 })],
    ['201 with the right body', () => new Response(JSON.stringify({ status: 'stored' }), { status: 201 })],
];

for (const [name, respond] of NOT_A_CONFIRMATION) {
    test(`post: "sent" needs the API's explicit word, not any 2xx: ${name}`, async () => {
        mockCollector(respond);

        const plain = await post();
        assert.equal(plain.status, 502);
        assert.match(await plain.text(), NOT_SENT);

        const scripted = await post({ message: 'Again.' }, { accept: 'application/json' });
        assert.deepEqual(await scripted.json(), { ok: false });
    });
}

test('post: an unreachable API is a failure, never a confirmation', async () => {
    globalThis.fetch = (async () => {
        throw new TypeError('fetch failed');
    }) as typeof fetch;

    const response = await post();

    assert.equal(response.status, 502);
    assert.match(await response.text(), NOT_SENT);
});

test('post: without the secret or the API URL nothing is forwarded and nothing is confirmed', async () => {
    delete process.env.FOUNDRY_CONTACT_SECRET;
    assert.equal((await post()).status, 503);

    process.env.FOUNDRY_CONTACT_SECRET = '   ';
    assert.equal((await post()).status, 503, 'blank is not a secret');

    process.env.FOUNDRY_CONTACT_SECRET = SECRET;
    delete process.env.FOUNDRY_API_URL;
    assert.equal((await post()).status, 503);

    assert.equal(forwarded.length, 0);
});

test('post: the secret never travels in clear', async () => {
    const refused = ['http://foundry.example/api/v1', 'http://10.0.0.52/api/v1', 'http://localhost.evil.example/api/v1', 'ftp://foundry.example/api/v1', 'not a url'];
    for (const base of refused) {
        process.env.FOUNDRY_API_URL = base;

        assert.equal(resolveCollectorUrl(), null, base);
        assert.equal((await post({ message: base })).status, 503, base);
    }
    assert.equal(forwarded.length, 0, 'nothing was sent, so no secret left');

    // A developer's own machine is the one exception.
    for (const base of ['http://127.0.0.1:8001/api/v1', 'http://localhost:8000/api/v1/', 'http://[::1]:8001/api/v1', 'http://foundry.localhost/api/v1']) {
        process.env.FOUNDRY_API_URL = base;
        assert.ok(resolveCollectorUrl()?.endsWith('/api/v1/events/contact-messages'), base);
    }
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1';
    assert.equal(resolveCollectorUrl(), 'https://foundry.example/api/v1/events/contact-messages');
});

test('script: the page gets the outcome of this message as JSON, and can send again', async () => {
    const sent = await post({}, { accept: 'application/json' });
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), { ok: true });

    mockCollector(() => new Response('{"reason":"malformed"}', { status: 422 }));
    const refused = await post({ message: 'Another one.' }, { accept: 'application/json' });
    assert.equal(refused.status, 422);
    assert.deepEqual(await refused.json(), { ok: false }, 'the reason stays between the two servers');
});

test('post: a form posted from another website is refused before the API is asked', async () => {
    const response = await post({}, { origin: 'https://elsewhere.example' });

    assert.equal(response.status, 403);
    assert.match(await response.text(), NOT_SENT);
    assert.equal(forwarded.length, 0);
});

test('post: the return path can never leave the website', async () => {
    for (const page of ['https://elsewhere.example/', '//elsewhere.example', '/\\elsewhere.example', 'javascript:alert(1)', '/a b', '/x?next=//elsewhere.example']) {
        assert.equal(safeReturnPath(page), '/', page);
    }
    assert.equal(safeReturnPath('/fr/contact'), '/fr/contact');
    assert.equal(safeReturnPath('/nous-%C3%A9crire/'), '/nous-%C3%A9crire/');
    assert.equal(safeReturnPath(undefined), '/');

    const response = await post({ page: 'https://elsewhere.example/', locale: '"><script>' });
    const location = new URL(response.headers.get('location')!, 'https://rome-billets.example');
    assert.equal(location.searchParams.get('p'), '/');
    assert.equal(location.searchParams.get('l'), 'en', 'a locale that is not one falls back');
    assert.equal(forwarded[0].body.page, '/');
});

test('body: a declared length over the limit is refused before a byte is read', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            pulled++;
            controller.enqueue(new Uint8Array(1024));
        },
    });
    const request = new Request('https://rome-billets.example/send-message', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(10 * 1024 * 1024) },
        body,
        duplex: 'half',
    } as RequestInit);

    assert.equal(await readBodyCapped(request), 413);
    assert.ok(pulled <= 1, 'nothing was consumed');
});

test('body: a chunked body with no length is cut at the limit, never read whole', async () => {
    let sent = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
            sent += 16 * 1024;
            controller.enqueue(new Uint8Array(16 * 1024).fill(97));
        },
        cancel() {
            cancelled = true;
        },
    });
    const url = new URL('https://rome-billets.example/send-message');
    const request = new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://rome-billets.example' },
        body: endless,
        duplex: 'half',
    } as RequestInit);
    assert.equal(request.headers.get('content-length'), null);

    const response = await handleContactRequest({ request, url });

    assert.equal(response.status, 413);
    assert.equal(cancelled, true, 'the stream is cancelled, not drained');
    assert.ok(sent <= 128 * 1024, `read ${sent} bytes of an endless body`);
    assert.equal(forwarded.length, 0);
});

test('body: a lying Content-Length does not get more than the limit read', async () => {
    const big = new Uint8Array(200 * 1024).fill(97);
    const request = new Request('https://rome-billets.example/send-message', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(big);
                controller.close();
            },
        }),
        duplex: 'half',
    } as RequestInit);
    request.headers.set('content-length', '10');

    assert.equal(await readBodyCapped(request), 413);
    assert.ok((await readBodyCapped(new Request('https://x.example/', { method: 'POST', body: 'a=1' }))) instanceof Uint8Array);
});

test('body: only a form is read at all', async () => {
    const url = new URL('https://rome-billets.example/send-message');
    const response = await handleContactRequest({
        request: new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' }),
        url,
    });

    assert.equal(response.status, 415);
    assert.equal(forwarded.length, 0);
});

test('sender: an address the visitor writes is never the sender', async () => {
    // The edge says 203.0.113.7; the client claims to be somebody else, a new one each time.
    for (let attempt = 1; attempt <= 5; attempt++) {
        const response = await post({ message: `Message ${attempt}` }, { 'x-forwarded-for': `198.51.100.${attempt}`, 'cf-connecting-ip': '203.0.113.7' });
        assert.equal(response.status, 303);
        assert.equal(forwarded.at(-1)!.body.ip, '203.0.113.7');
    }

    const sixth = await post({ message: 'One too many' }, { 'x-forwarded-for': '198.51.100.99', 'cf-connecting-ip': '203.0.113.7' });
    assert.equal(sixth.status, 429, 'rotating a forged header does not reset the limit');
    assert.equal(forwarded.length, 5, 'the sixth never reaches the API');

    // Another visitor, as the edge sees it, is not held back.
    assert.equal((await post({}, { 'cf-connecting-ip': '198.51.100.9' })).status, 303);
});

test('sender: with no trusted edge configured, everybody shares one strict limit', async () => {
    delete process.env.TRUSTED_CLIENT_IP_HEADER;

    for (let attempt = 1; attempt <= 5; attempt++) {
        // A different claimed address each time: none is believed.
        const response = await post({ message: `Message ${attempt}` }, { 'x-forwarded-for': `198.51.100.${attempt}`, 'cf-connecting-ip': `198.51.100.${attempt}` });
        assert.equal(response.status, 303);
        assert.equal(forwarded.at(-1)!.body.ip, null, 'the API is told there is no sender, and applies its own shared limit');
    }

    assert.equal((await post({ message: 'One too many' }, { 'x-forwarded-for': '198.51.100.77' })).status, 429);
    assert.equal(forwarded.length, 5);
});

test('sender: the one place that decides which address is trusted', () => {
    const headers = (entries: Record<string, string>): Headers => new Headers(entries);
    const forged = { 'x-forwarded-for': '198.51.100.1, 203.0.113.7', 'cf-connecting-ip': '192.0.2.44', 'x-real-ip': '192.0.2.55' };

    delete process.env.TRUSTED_CLIENT_IP_HEADER;
    assert.equal(trustedClientAddress(headers(forged), '192.0.2.1'), null, 'unset: nothing is trusted');

    process.env.TRUSTED_CLIENT_IP_HEADER = 'CF-Connecting-IP';
    assert.equal(trustedClientAddress(headers(forged), '192.0.2.1'), '192.0.2.44');
    assert.equal(trustedClientAddress(headers({ 'x-forwarded-for': '198.51.100.1' }), '192.0.2.1'), null, 'the named header is missing');
    assert.equal(trustedClientAddress(headers({ 'cf-connecting-ip': 'not-an-address' })), null);
    assert.equal(trustedClientAddress(headers({ 'cf-connecting-ip': '2001:db8::1' })), '2001:db8::1');

    process.env.TRUSTED_CLIENT_IP_HEADER = 'x-forwarded-for';
    assert.equal(trustedClientAddress(headers(forged)), '203.0.113.7', 'the hop the proxy appended, never the leftmost');
    assert.equal(trustedClientAddress(headers({ 'x-forwarded-for': '198.51.100.1, [2001:db8::2]:443' })), '2001:db8::2');

    process.env.TRUSTED_CLIENT_IP_HEADER = 'connection';
    assert.equal(trustedClientAddress(headers({}), '::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(trustedClientAddress(headers(forged), '198.51.100.1'), null, 'no proxy was declared, yet the header is there');
});

test('rate limiter: a fixed window per key that forgets what expired', () => {
    const limiter = createRateLimiter(2, 1000);

    assert.equal(limiter.hit('a', 0), true);
    assert.equal(limiter.hit('a', 10), true);
    assert.equal(limiter.hit('a', 20), false);
    assert.equal(limiter.hit('b', 20), true, 'keys are counted apart');
    assert.equal(limiter.hit('a', 1001), true, 'a new window after the first expired');
});

test('other methods are refused', async () => {
    const url = new URL('https://rome-billets.example/send-message');
    const response = await handleContactRequest({ request: new Request(url, { method: 'PUT' }), url });

    assert.equal(response.status, 405);
});

test('stamp: signed with the shared secret in the shape the API verifies', async () => {
    const now = Date.UTC(2026, 11, 13, 10, 0, 0);
    const stamp = await issueStamp(TOKEN, SECRET, now);

    assert.ok(stamp);
    const match = /^(s1\.42\.(\d+)\.([a-f0-9]{24}))\.([a-f0-9]{64})$/.exec(stamp);
    assert.ok(match, `unexpected stamp shape: ${stamp}`);
    assert.equal(Number(match[2]), now / 1000);
    // The same HMAC-SHA256 as PHP's hash_hmac('sha256', payload, secret).
    assert.equal(match[4], createHmac('sha256', SECRET).update(match[1]).digest('hex'));

    assert.notEqual(await issueStamp(TOKEN, SECRET, now), stamp, 'a fresh nonce each time: single use');
    assert.equal(await issueStamp('not-a-token', SECRET, now), null);
    assert.equal(await issueStamp(null, SECRET, now), null);
});

test('stamp: served on GET for a well-formed token only, and never cached', async () => {
    const ask = (query: string): Promise<Response> => {
        const url = new URL(`https://rome-billets.example/send-message${query}`);
        return handleContactRequest({ request: new Request(url), url });
    };

    const served = await ask(`?t=${TOKEN}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('cache-control'), 'no-store');
    assert.match(((await served.json()) as { stamp: string }).stamp, /^s1\.42\./);

    assert.equal((await ask('')).status, 400);
    assert.equal((await ask('?t=forged')).status, 400);

    delete process.env.FOUNDRY_CONTACT_SECRET;
    assert.equal((await ask(`?t=${TOKEN}`)).status, 503);
    assert.equal(forwarded.length, 0, 'a stamp never calls the API');
});

test('a redirect answered by the receiving end is not followed and is not a confirmation', async () => {
    let redirectMode: RequestRedirect | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        redirectMode = init?.redirect;
        // What `manual` hands back: the 3xx itself, its target untouched.
        return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/login' } });
    }) as typeof fetch;

    const response = await post({}, { accept: 'application/json' });

    assert.equal(redirectMode, 'manual', 'never `follow`; `error` is refused by the Workers runtime');
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { ok: false });
});
