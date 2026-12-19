/**
 * Server side of the contact form (lib/forms/gateway.ts handing over to
 * lib/contact-form.ts), through the `basic` theme's dialect, with a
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
import { readFileSync } from 'node:fs';
import { trustedClientAddress } from '../src/lib/client-address.ts';
import { __resetContactRateLimits, resolveCollectorUrl } from '../src/lib/contact-form.ts';
import { createRateLimiter, issueReceipt, issueStamp, readBodyCapped, readReceipt, safeReturnPath } from '../src/lib/form-relay.ts';
import { handleFormRequest } from '../src/lib/forms/gateway.ts';
import { formDialectOf } from '../src/lib/forms/registry.ts';
import { printContext, readContext } from '../src/lib/forms/submission.ts';
import fr from '../src/lib/i18n/fr.ts';
import { TOKEN, postedForm, type Typed } from './support/posted-form.ts';

const SECRET = 'test-secret-not-a-real-one';
const DIALECT = formDialectOf('basic');
const ACTION = '/api/contact';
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

/** The gateway's answer; a test fails when the request is not a form's. */
async function handle(args: { request: Request; url: URL; clientAddress?: string }): Promise<Response> {
    const response = await handleFormRequest({ ...args, template: 'basic' });
    assert.ok(response, 'answered by the forms');

    return response;
}

function post(typed: Typed = {}, headers: Record<string, string> = {}): Promise<Response> {
    const body = new URLSearchParams(postedForm('basic', 'contact', typed).fields);
    const url = new URL(`https://rome-billets.example${ACTION}`);

    return handle({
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

test('paths: a form answers on the address of its theme, whole, and nowhere else', async () => {
    const ask = (pathname: string, method = 'POST'): Promise<Response | null> => {
        const url = new URL(`https://rome-billets.example${pathname}`);
        return handleFormRequest({ request: new Request(url, { method }), url, template: 'basic' });
    };

    assert.ok(await ask('/api/contact'));
    assert.ok(await ask('/api/contact/'));
    for (const other of ['/', '/contact', '/fr/api/contact', '/api/contact/extra', '/send-message', '/wp-comments-post.php', '/forms/contact.php']) {
        assert.equal(await ask(other), null, other);
    }
    assert.equal(await ask('/api/contact', 'GET'), null, 'opened by hand it is a page that does not exist');
    assert.equal(await ask('/api/contact', 'PUT'), null);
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
    assert.equal(location.pathname, ACTION, 'the handler itself, not a fragment of a static page');
    assert.equal(location.hash, '');
    assert.deepEqual([...location.searchParams.keys()], ['done'], 'one opaque value');

    const confirmation = await handle({ request: new Request(location), url: location });
    assert.equal(confirmation.status, 200);
    assert.equal(confirmation.headers.get('cache-control'), 'no-store');
    assert.equal(confirmation.headers.get('x-robots-tag'), 'noindex');
    const html = await confirmation.text();
    assert.match(html, /<html lang="fr">/);
    assert.match(html, /role="status">C&#39;est noté, merci : votre message nous est parvenu\.</);
    assert.match(html, /<a href="\/fr\/contact">Revenir à la page<\/a>/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(html, /@|mailto:|—/);
});

test('no script: nothing but a valid, recent receipt shows "sent"', async () => {
    const now = Date.UTC(2026, 11, 13, 10, 0, 0);
    const about = { kind: 'contact', locale: 'fr', page: '/fr/contact' } as const;
    const receipt = await issueReceipt(about, SECRET, now);

    assert.deepEqual(await readReceipt(receipt, SECRET, now + 60_000), about);
    assert.equal(await readReceipt(receipt, SECRET, now + 601_000), null, 'ten minutes, then it opens nothing');
    assert.equal(await readReceipt(receipt, SECRET, now - 5_000), null);
    assert.equal(await readReceipt(receipt.replace('|fr|', '|en|'), SECRET, now), null, 'the locale is signed');
    assert.equal(await readReceipt(receipt.replace('/fr/contact', '/elsewhere'), SECRET, now), null, 'the return path is signed');
    assert.equal(await readReceipt(receipt.replace('contact|', 'newsletter|'), SECRET, now), null, 'the form is signed');
    assert.equal(await readReceipt(receipt, 'another-secret', now), null);
    assert.equal(await readReceipt(null, SECRET, now), null);

    // A link anybody can write shows no confirmation.
    for (const query of ['?done=forged', `?done=${encodeURIComponent(receipt)}`, '?done=']) {
        const url = new URL(`https://rome-billets.example${ACTION}${query}`);
        const response = await handle({ request: new Request(url), url });
        assert.equal(response.status, 303, query);
        assert.doesNotMatch(await response.text(), /parvenu|reached/);
    }
});

test('post: what a bot typed in the honeypot is forwarded under a name the API knows', async () => {
    await post({ honeypot: 'filled by a bot' });

    assert.equal((forwarded[0].body.fields as Record<string, string>).fq_a7, 'filled by a bot');
    const known = readFileSync(new URL('../../app/Services/Forms/FormProtection.php', import.meta.url), 'utf-8');
    assert.match(known.slice(known.indexOf('HONEYPOT_FIELDS = [')).split('];')[0], /'fq_a7'/);
});

test('post: a form without its honeypot, its stamp field or its token is not ours: refused, never forwarded', async () => {
    const { fields } = postedForm('basic', 'contact');
    for (const missing of ['aside', 'opened', 'form', 'topic', 'body']) {
        const { [missing]: _, ...rest } = fields;
        const url = new URL(`https://rome-billets.example${ACTION}`);
        const response = await handle({ request: new Request(url, { method: 'POST', body: new URLSearchParams(rest) }), url });
        assert.equal(response.status, 422, missing);
    }
    assert.equal(forwarded.length, 0);
});

for (const status of [401, 422, 429, 500, 503]) {
    test(`post: the visitor is not told "sent" when the API answers ${status}`, async () => {
        mockCollector(() => new Response(JSON.stringify({ reason: 'too_fast' }), { status }));

        const response = await post();

        assert.equal(response.status, status === 422 || status === 429 ? status : 502);
        assert.equal(response.headers.get('location'), null, 'no redirect to anything that could read as a confirmation');
        const html = await response.text();
        assert.match(html, NOT_SENT);
        assert.match(html, /L&#39;envoi n&#39;a pas abouti/);
        assert.match(html, /Revenez en arrière dans votre navigateur/, 'the back button returns to the form with its text');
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
        assert.deepEqual(await scripted.json(), { received: false, note: fr.themeForms.basic.contact.error });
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
    assert.deepEqual(await sent.json(), { received: true, note: fr.themeForms.basic.contact.sent });

    mockCollector(() => new Response('{"reason":"malformed"}', { status: 422 }));
    const refused = await post({ message: 'Another one.' }, { accept: 'application/json' });
    assert.equal(refused.status, 422);
    assert.deepEqual(await refused.json(), { received: false, note: fr.themeForms.basic.contact.error }, 'the reason stays between the two servers');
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

    const context = printContext(DIALECT, 'contact', { token: TOKEN, locale: '"><script>', page: 'https://elsewhere.example/' });
    assert.deepEqual(readContext(DIALECT, context), { token: TOKEN, locale: 'en', page: '/' }, 'whatever the field was made to carry');
});

test('body: a declared length over the limit is refused before a byte is read', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            pulled++;
            controller.enqueue(new Uint8Array(1024));
        },
    });
    const request = new Request('https://rome-billets.example/api/contact', {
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
    const url = new URL('https://rome-billets.example/api/contact');
    const request = new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://rome-billets.example' },
        body: endless,
        duplex: 'half',
    } as RequestInit);
    assert.equal(request.headers.get('content-length'), null);

    const response = await handle({ request, url });

    assert.equal(response.status, 413);
    assert.equal(cancelled, true, 'the stream is cancelled, not drained');
    assert.ok(sent <= 128 * 1024, `read ${sent} bytes of an endless body`);
    assert.equal(forwarded.length, 0);
});

test('body: a lying Content-Length does not get more than the limit read', async () => {
    const big = new Uint8Array(200 * 1024).fill(97);
    const request = new Request('https://rome-billets.example/api/contact', {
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
    const url = new URL('https://rome-billets.example/api/contact');
    const response = await handle({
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

test('stamp: served for a form token of this theme only, and never cached', async () => {
    const ask = (context: string): Promise<Response> => {
        const url = new URL(`https://rome-billets.example${ACTION}?form=${encodeURIComponent(context)}`);
        return handle({ request: new Request(url), url });
    };
    const context = printContext(DIALECT, 'contact', { token: TOKEN, locale: 'fr', page: '/fr/contact' })!;

    const served = await ask(context);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('cache-control'), 'no-store');
    const { opened } = (await served.json()) as { opened: string };
    assert.doesNotMatch(opened, /s1\./, 'nothing recognisable in it');
    await post({ stamp: '' });
    assert.equal(forwarded[0].body.stamp, null);

    // Put back in the form, it reaches the API as it was signed.
    const url = new URL(`https://rome-billets.example${ACTION}`);
    await handle({ request: new Request(url, { method: 'POST', body: new URLSearchParams({ ...postedForm('basic', 'contact').fields, opened }) }), url });
    const match = /^(s1\.42\.\d+\.[a-f0-9]{24})\.([a-f0-9]{64})$/.exec(String(forwarded[1].body.stamp));
    assert.ok(match);
    assert.equal(match[2], createHmac('sha256', SECRET).update(match[1]).digest('hex'));

    assert.equal((await ask('')).status, 400);
    assert.equal((await ask('forged')).status, 400);
    assert.equal((await ask(TOKEN)).status, 400, 'the bare token is not what a page prints');

    delete process.env.FOUNDRY_CONTACT_SECRET;
    assert.equal((await ask(context)).status, 503);
    assert.equal(forwarded.length, 2, 'a stamp never calls the API');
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
    assert.deepEqual(await response.json(), { received: false, note: fr.themeForms.basic.contact.error });
});
