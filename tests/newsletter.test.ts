/**
 * Server side of the newsletter (lib/newsletter.ts), driven with a
 * mocked fetch standing in for the Foundry API. What is pinned: the
 * visitor is told "check your inbox" ONLY on Foundry's explicit answer
 * and learns nothing else from the form; the sealed wording and the
 * box travel untouched; a link of a mail does what Foundry says it
 * did and nothing on any other answer; a mail client's one-click POST
 * is marked as such; nothing is forwarded without the shared secret.
 *
 * Every address below is made up.
 *
 * Run: `npm test`.
 */
import { test, beforeEach, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { AFFILIATE_PROXY_PREFIXES } from '../src/lib/affiliate-prefixes.ts';
import { __resetNewsletterRateLimits } from '../src/lib/newsletter.ts';
import { handleFormRequest } from '../src/lib/forms/gateway.ts';
import { NEWSLETTER_PATHS, matchNewsletterPath, newsletterRouteIncludes } from '../src/lib/newsletter-paths.ts';
import fr from '../src/lib/i18n/fr.ts';
import { TOKEN, WORDING, postedForm, type Typed } from './support/posted-form.ts';

const SECRET = 'test-secret-not-a-real-one';
const LINK = `c1.7.19.1797156000.${'c'.repeat(16)}.${'d'.repeat(64)}`;
const ORIGIN = 'https://rome-billets.example';
const realFetch = globalThis.fetch;

interface Forwarded {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    redirect?: string;
}

let forwarded: Forwarded[] = [];

function mockApi(respond: () => Response | Promise<Response>): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        forwarded.push({
            url: String(input),
            headers: init?.headers as Record<string, string>,
            body: JSON.parse(String(init?.body)),
            redirect: init?.redirect,
        });
        return respond();
    }) as typeof fetch;
}

const answer = (body: unknown, status = 200) => (): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The gateway's answer, for a website of the `basic` theme. */
async function handle(args: { request: Request; url: URL; clientAddress: string }): Promise<Response> {
    const response = await handleFormRequest({ ...args, template: 'basic' });
    assert.ok(response, 'answered by the forms');

    return response;
}

function post(typed: Typed = {}, headers: Record<string, string> = {}): Promise<Response> {
    const { action, fields } = postedForm('basic', 'newsletter', { page: '/fr/colisee', email: 'reader@placeholder.invalid', ...typed });
    const url = new URL(`${ORIGIN}${action}`);

    return handle({
        request: new Request(url, {
            method: 'POST',
            headers: {
                'content-type': 'application/x-www-form-urlencoded',
                origin: ORIGIN,
                'user-agent': 'TestBrowser/1.0',
                'cf-ipcountry': 'FR',
                'cf-connecting-ip': '203.0.113.7',
                ...headers,
            },
            body: new URLSearchParams(fields),
        }),
        url,
        clientAddress: '203.0.113.7',
    });
}

function open(query: string, init: RequestInit = {}, path = '/list-signup'): Promise<Response> {
    const url = new URL(`${ORIGIN}${path}?${query}`);

    return handle({
        request: new Request(url, { headers: { 'user-agent': 'MailClient/1.0', 'cf-connecting-ip': '203.0.113.9' }, ...init }),
        url,
        clientAddress: '203.0.113.9',
    });
}

beforeEach(() => {
    forwarded = [];
    __resetNewsletterRateLimits();
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1/';
    process.env.FOUNDRY_CONTACT_SECRET = SECRET;
    process.env.TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';
    mockApi(answer({ status: 'stored' }));
});

afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.FOUNDRY_API_URL;
    delete process.env.FOUNDRY_CONTACT_SECRET;
    delete process.env.TRUSTED_CLIENT_IP_HEADER;
});

test('paths: one root-level segment, none shared with a redirect prefix', () => {
    for (const path of NEWSLETTER_PATHS) {
        assert.equal(matchNewsletterPath(`/${path}`), true);
        assert.equal(matchNewsletterPath(`/${path}/`), true);
        assert.equal(matchNewsletterPath(`/fr/${path}`), false, 'root level only');
        assert.ok(!(AFFILIATE_PROXY_PREFIXES as readonly string[]).includes(path));
    }
    assert.equal(matchNewsletterPath('/'), false);
    assert.deepEqual(newsletterRouteIncludes(), NEWSLETTER_PATHS.flatMap((path) => [`/${path}`, `/${path}/`]), "both spellings the matcher accepts");
});

test('sign-up: forwarded with the secret, the sealed wording and the box as the visitor left it', async () => {
    const response = await post({ partnerOffers: true }, { accept: 'application/json' });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true, note: fr.themeForms.basic.newsletter.sent });
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].url, 'https://foundry.example/api/v1/events/newsletter/subscriptions');
    assert.equal(forwarded[0].headers.Authorization, `Bearer ${SECRET}`);
    // `manual`, never `follow`: the Workers runtime rejects `error` outright.
    assert.equal(forwarded[0].redirect, 'manual', 'the secret is never replayed to a redirect target');
    assert.deepEqual(forwarded[0].body, {
        token: TOKEN,
        stamp: null,
        wording: WORDING,
        locale: 'fr',
        page: '/fr/colisee',
        host: 'rome-billets.example',
        country: 'FR',
        user_agent: 'TestBrowser/1.0',
        ip: '203.0.113.7',
        fields: { email: 'reader@placeholder.invalid', fq_a7: '', partner_offers: '1' },
    });
});

test('sign-up: a box left alone is simply absent, never sent as agreed', async () => {
    await post({}, { accept: 'application/json' });

    assert.equal('partner_offers' in (forwarded[0].body.fields as object), false);
});

test('sign-up without JavaScript: a redirect to a "check your inbox" page that only its receipt opens', async () => {
    const response = await post();

    assert.equal(response.status, 303, 'a reload does not sign up again');
    const location = response.headers.get('location')!;
    assert.match(location, /^\/api\/subscribe\?done=[A-Za-z0-9_-]+$/);

    const page = await open(location.split('?')[1], {}, '/api/subscribe');
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /<html lang="fr">/);
    assert.match(html, /role="status"/);
    assert.match(html, /le lien reçu termine votre inscription/);
    assert.match(html, /<a href="\/fr\/colisee">Revenir à la page<\/a>/);
    assert.match(html, /noindex/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(html, /placeholder\.invalid|—/);

    // Altered or invented, a receipt confirms nothing.
    for (const query of [`${location.split('?')[1]}AA`, 'done=invented']) {
        const refused = await open(query, {}, '/api/subscribe');
        assert.equal(refused.status, 303);
        assert.equal(refused.headers.get('location'), '/');
    }
});

const NOT_TAKEN: Array<[string, () => Response | Promise<Response>, number]> = [
    ['Foundry refuses it (422)', answer({ reason: 'invalid_email' }, 422), 422],
    ['Foundry rate limits it (429)', answer({ reason: 'rate_limited' }, 429), 429],
    ['Foundry does not know this server (401)', answer({ reason: 'unauthenticated' }, 401), 502],
    ['a 200 says something else', answer({ status: 'ok' }), 502],
    ['a 200 is a page, not an answer', () => new Response('<html>login</html>', { status: 200 }), 502],
    ['a bare 204', () => new Response(null, { status: 204 }), 502],
    ['Foundry is unreachable', () => { throw new TypeError('fetch failed'); }, 502],
];

for (const [name, respond, status] of NOT_TAKEN) {
    test(`sign-up: never "check your inbox" when ${name}`, async () => {
        mockApi(respond);

        const scripted = await post({}, { accept: 'application/json' });
        assert.equal(scripted.status, status);
        assert.deepEqual(await scripted.json(), { received: false, note: fr.themeForms.basic.newsletter.error }, 'and never why');

        const plain = await post();
        assert.equal(plain.status, status);
        const html = await plain.text();
        assert.match(html, /role="alert"/);
        assert.doesNotMatch(html, /invalid_email|rate_limited|unauthenticated/);
    });
}

test('sign-up: nothing leaves without a secret, an https API, a form of this origin or a form body', async () => {
    delete process.env.FOUNDRY_CONTACT_SECRET;
    assert.equal((await post()).status, 503);
    process.env.FOUNDRY_CONTACT_SECRET = SECRET;

    process.env.FOUNDRY_API_URL = 'http://foundry.example/api/v1';
    assert.equal((await post()).status, 503, 'the secret is not sent in clear');
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1/';

    assert.equal((await post({}, { origin: 'https://elsewhere.example' })).status, 403);
    assert.equal((await post({}, { 'content-type': 'application/json' })).status, 415);
    assert.equal((await post({}, { 'content-length': '999999999' })).status, 413);
    assert.equal(forwarded.length, 0);
});

test('sign-up: a sender is limited before Foundry is asked, and the page it returns to is one of this website', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
        assert.equal((await post({}, { accept: 'application/json' })).status, 200);
    }
    assert.equal((await post({}, { accept: 'application/json' })).status, 429);
    assert.equal(forwarded.length, 5);

    __resetNewsletterRateLimits();
    await post({ page: 'https://elsewhere.example/x' });
    assert.equal(forwarded.at(-1)!.body.page, '/');
});

test('stamp: asked with the form\'s own token, where the form posts', async () => {
    const { fields } = postedForm('basic', 'newsletter');
    const response = await open(`form=${fields.form}`, {}, '/api/subscribe');

    assert.equal(response.status, 200);
    assert.ok(((await response.json()) as { opened: string }).opened);
    assert.equal((await open('form=nope', {}, '/api/subscribe')).status, 400);
    assert.equal(forwarded.length, 0);
});

/** The button of a link's page, pressed: a POST from this website carrying the theme's button field. */
function press(query: string, headers: Record<string, string> = {}): Promise<Response> {
    return open(query, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'user-agent': 'Browser/1.0', 'cf-connecting-ip': '203.0.113.9', ...headers },
        body: 'intent=proceed',
    });
}

const QUESTIONS: Array<[string, string, RegExp, string]> = [
    ['c1', LINK, /appuyez sur le bouton pour confirmer/, 'Confirmer mon inscription'],
    ['u1', `u1.7.1.${'e'.repeat(64)}`, /Appuyez sur le bouton pour vous désinscrire/, 'Me désinscrire'],
    ['p1', `p1.7.1.${'e'.repeat(64)}`, /ne plus recevoir les offres de partenaires/, 'Ne plus recevoir les offres de partenaires'],
];

for (const [action, token, question, button] of QUESTIONS) {
    test(`link ${action}: opening it changes nothing and shows one button`, async () => {
        mockApi(answer({ status: 'ready', action, locale: 'fr', page: '/fr/colisee', partner_offers: action === 'c1' ? true : null, partner_withdrawal_token: null }));

        // What a mail scanner or a preview does, any number of times.
        const responses = [await open(`k=${token}&l=en`), await open(`k=${token}&l=en`)];
        const html = (await responses[0].text()).replace(/&#39;/g, "'");

        assert.equal(responses[0].status, 200);
        assert.equal(forwarded.length, 2);
        for (const sent of forwarded) {
            assert.equal(sent.url, 'https://foundry.example/api/v1/events/newsletter/links');
            assert.equal(sent.headers.Authorization, `Bearer ${SECRET}`);
            assert.deepEqual(sent.body, { token, act: false, one_click: false, host: 'rome-billets.example', country: null, user_agent: 'MailClient/1.0', ip: '203.0.113.9' }, 'a GET never asks Foundry to act');
        }
        assert.match(html, /<html lang="fr">/, 'the language the subscription was made in');
        assert.match(html, question);
        assert.doesNotMatch(html, /est confirmée|Vous êtes désinscrit|C'est fait/, 'nothing is said to be done');

        const forms = html.match(/<form[^>]*>[\s\S]*?<\/form>/g) ?? [];
        assert.equal(forms.length, 1);
        assert.match(forms[0], new RegExp(`<form method="post" action="/list-signup\\?k=${token.replace(/\./g, '\\.')}&#38;l=fr">`), 'posts back to this very link, on this website');
        assert.match(forms[0], /<input type="hidden" name="intent" value="proceed">/);
        assert.match(forms[0], new RegExp(`<button>${button}</button>`));
        assert.doesNotMatch(html, /<script|<a href/, 'no script presses the button, and there is no other way on');
        assert.match(html, /noindex/);
        assert.equal(responses[0].headers.get('cache-control'), 'no-store');
        assert.equal(/Cette inscription inclut les offres de partenaires\./.test(html), action === 'c1', 'the confirmation says what it would agree to');
        assert.doesNotMatch(html, /—|@/);
    });
}

test('link: a confirmation without partner offers says so before the button', async () => {
    mockApi(answer({ status: 'ready', action: 'c1', locale: 'fr', page: '/fr/colisee', partner_offers: false, partner_withdrawal_token: null }));

    const html = (await (await open(`k=${LINK}&l=fr`)).text()).replace(/&#39;/g, "'");

    assert.match(html, /Cette inscription n'inclut pas les offres de partenaires\./);
    assert.ok(html.indexOf("n'inclut pas") < html.indexOf('<form'), 'read before pressing');
});

test('link: an opened link that has nothing left to do, or an answer that names no known action, shows no button', async () => {
    mockApi(answer({ status: 'unsubscribed', action: null, locale: 'fr', page: '/fr/colisee' }));
    const done = await (await open(`k=u1.7.1.${'e'.repeat(64)}&l=fr`)).text();
    assert.match(done, /Vous êtes désinscrit/);
    assert.doesNotMatch(done, /<form/);

    mockApi(answer({ status: 'ready', action: 'x9', locale: 'fr', page: '/' }));
    const unknown = await open(`k=${LINK}&l=fr`);
    assert.equal(unknown.status, 502);
    assert.doesNotMatch(await unknown.text(), /<form/);
});

const LINKS: Array<[string, RegExp]> = [
    ['confirmed', /Votre inscription est confirmée/],
    ['unsubscribed', /Vous êtes désinscrit/],
    ['partner_withdrawn', /plus d&#39;offres de partenaires/],
];

for (const [status, sentence] of LINKS) {
    test(`link: "${status}" is told once the button is pressed, on Foundry's word, with a way back`, async () => {
        mockApi(answer({ status, action: null, locale: 'fr', page: '/fr/colisee', partner_offers: status === 'confirmed' ? false : null, partner_withdrawal_token: null }));

        const response = await press(`k=${LINK}&l=en`);
        const html = await response.text();

        assert.equal(response.status, 200);
        assert.deepEqual(forwarded[0].body, { token: LINK, act: true, one_click: false, host: 'rome-billets.example', country: null, user_agent: 'Browser/1.0', ip: '203.0.113.9' });
        assert.match(html, /<html lang="fr">/);
        assert.match(html, sentence);
        assert.match(html, /role="status"/);
        assert.match(html, /<a href="\/fr\/colisee">Retour au site<\/a>/);
        assert.doesNotMatch(html, /<form/, 'done: no button left');
        assert.equal(/n&#39;inclut pas les offres de partenaires/.test(html), status === 'confirmed');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.doesNotMatch(html, /—|@/);
    });
}

test('link: a confirmation that includes partner offers says so and links to their withdrawal alone', async () => {
    const withdrawal = `p1.7.1.${'f'.repeat(64)}`;
    mockApi(answer({ status: 'confirmed', action: null, locale: 'fr', page: '/fr/colisee', partner_offers: true, partner_withdrawal_token: withdrawal }));

    const html = await (await press(`k=${LINK}&l=fr`)).text();

    assert.match(html, /Cette inscription inclut les offres de partenaires\./);
    assert.match(html, new RegExp(`<a href="/list-signup\\?k=${withdrawal.replace(/\./g, '\\.')}&#38;l=fr">Ne plus recevoir seulement les offres de partenaires</a>`));

    // Only a token shaped like a withdrawal link of ours becomes a link, and only on this website.
    for (const token of ['https://elsewhere.example/x', `u1.7.1.${'f'.repeat(64)}`, '"><script>']) {
        mockApi(answer({ status: 'confirmed', action: null, locale: 'fr', page: '/fr/colisee', partner_offers: true, partner_withdrawal_token: token }));
        const other = await (await press(`k=${LINK}&l=fr`)).text();
        assert.doesNotMatch(other, /elsewhere|<script>|k=u1/);
        assert.equal((other.match(/<a href/g) ?? []).length, 1, 'the way back only');
    }
});

test('link: the button is pressed from this website or not at all', async () => {
    mockApi(answer({ status: 'confirmed', action: null, locale: 'fr', page: '/fr/colisee', partner_offers: false, partner_withdrawal_token: null }));

    const foreign = await press(`k=${LINK}&l=fr`, { origin: 'https://elsewhere.example' });

    assert.equal(foreign.status, 403);
    assert.equal(forwarded.length, 0, 'another website cannot press it for a visitor');
});

test('link: expired, used, altered or unanswered, it says so and never that something was done', async () => {
    const cases: Array<[() => Response | Promise<Response>, number]> = [
        [answer({ status: 'invalid', locale: null, page: null }), 404],
        [answer({ status: 'stored' }), 502],
        [answer({ reason: 'unauthenticated' }, 401), 502],
        [() => new Response('<html>ok</html>', { status: 200 }), 502],
        [() => { throw new TypeError('fetch failed'); }, 502],
    ];
    for (const [respond, status] of cases) {
        mockApi(respond);
        const response = await open(`k=${LINK}&l=fr`);
        const html = await response.text();

        assert.equal(response.status, status);
        assert.match(html, /role="alert"/);
        assert.match(html, /Ce lien n&#39;est plus valable/);
        assert.doesNotMatch(html, /confirmée|désinscrit/);
    }

    forwarded = [];
    assert.equal((await open('k=<script>&l=fr')).status, 404, 'not shaped like a link of ours: Foundry is not asked');
    assert.equal((await open('k=&l=fr')).status, 404);
    assert.equal(forwarded.length, 0);

    // The page a link lands on is one of this website, whatever the answer carries.
    mockApi(answer({ status: 'confirmed', locale: '"><script>', page: 'https://elsewhere.example' }));
    const html = await (await press(`k=${LINK}&l=fr`)).text();
    assert.match(html, /<a href="\/">/);
    assert.match(html, /<html lang="en">/);
    assert.doesNotMatch(html, /elsewhere|<script>/);
});

test('one-click: a mail client posts to the link, from no page, and gets a status with no body', async () => {
    mockApi(answer({ status: 'unsubscribed', locale: 'fr', page: '/fr/colisee' }));
    const link = `u1.7.1.${'e'.repeat(64)}`;

    const response = await open(`k=${link}&l=fr`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://mail.example', 'user-agent': 'MailClient/1.0', 'cf-connecting-ip': '203.0.113.9' },
        body: 'List-Unsubscribe=One-Click',
    });

    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
    assert.equal(forwarded[0].url, 'https://foundry.example/api/v1/events/newsletter/links');
    assert.equal(forwarded[0].body.one_click, true, 'Foundry lets a one-click post do nothing but unsubscribe');
    assert.equal(forwarded[0].body.act, false, 'not the button of a page');

    // Whatever a mail client sends as a body, it is a one-click request and never a pressed button.
    for (const init of [{ method: 'POST' }, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"intent":"proceed"}' }]) {
        await open(`k=${link}`, init);
        assert.deepEqual([forwarded.at(-1)!.body.one_click, forwarded.at(-1)!.body.act], [true, false]);
    }
    // And it is never answered with a question.
    mockApi(answer({ status: 'ready', action: 'u1', locale: 'fr', page: '/' }));
    const asked = await open(`k=${link}`, { method: 'POST' });
    assert.equal(asked.status, 502);
    assert.equal(await asked.text(), '');
    assert.equal(forwarded[0].body.token, link);

    mockApi(answer({ status: 'invalid', locale: null, page: null }));
    assert.equal((await open(`k=${link}`, { method: 'POST' })).status, 400);
    mockApi(() => { throw new TypeError('fetch failed'); });
    assert.equal((await open(`k=${link}`, { method: 'POST' })).status, 502, 'the mail client may try again');
});

test('link: a confirmation opened too often from one place, Foundry is no longer asked', async () => {
    mockApi(answer({ status: 'invalid', locale: null, page: null }));
    for (let attempt = 0; attempt < 30; attempt++) {
        await open(`k=${LINK}`);
    }

    assert.equal((await open(`k=${LINK}`)).status, 429);
    assert.equal(forwarded.length, 30);
});

test('link: no amount of junk on this website keeps a real unsubscription from reaching Foundry', async () => {
    // Junk shaped like links of every kind, from the address the subscriber will come from, far beyond any budget here.
    mockApi(answer({ status: 'invalid', locale: null, page: null }));
    for (let attempt = 0; attempt < 700; attempt++) {
        const kind = ['c1', 'u1', 'p1'][attempt % 3];
        await open(`k=${kind}.7.1.${String(attempt).padStart(64, '0')}`, attempt % 2 === 0 ? { method: 'POST' } : {});
    }
    assert.equal((await open(`k=${LINK}`)).status, 429, 'the confirmations are held back by now');
    const before = forwarded.length;

    // The one-click unsubscribe of a real mail, and the withdrawal button, still go to Foundry, which alone can tell.
    mockApi(answer({ status: 'unsubscribed', action: null, locale: 'fr', page: '/' }));
    const leave = `u1.7.1.${'e'.repeat(64)}`;
    assert.equal((await open(`k=${leave}`, { method: 'POST' })).status, 200);
    assert.equal((await open(`k=${leave}`)).status, 200);
    mockApi(answer({ status: 'partner_withdrawn', action: null, locale: 'fr', page: '/' }));
    assert.equal((await press(`k=p1.7.1.${'e'.repeat(64)}&l=fr`)).status, 200);
    assert.equal(forwarded.length, before + 3);
    assert.deepEqual([forwarded.at(-3)!.body.token, forwarded.at(-3)!.body.one_click], [leave, true]);

    // Foundry's own refusal of junk (its budget for bad signatures) is passed on as it is.
    mockApi(answer({ reason: 'rate_limited' }, 429));
    assert.equal((await open(`k=u1.7.1.${'0'.repeat(64)}`, { method: 'POST' })).status, 429);
});

test('paths: a mailed link\'s address answers a link and nothing else, on every theme', async () => {
    for (const template of ['basic', 'wp-classic', 'drupal-bartik', 'bootstrap-classic']) {
        for (const path of NEWSLETTER_PATHS) {
            const ask = (query: string, init: RequestInit = {}): Promise<Response | null> => {
                const url = new URL(`${ORIGIN}/${path}${query}`);
                return handleFormRequest({ request: new Request(url, init), url, template });
            };
            assert.equal(await ask(''), null, 'no page there');
            assert.equal(await ask(`?t=${TOKEN}`), null, 'no stamp there');
            assert.equal(await ask('?k=x', { method: 'DELETE' }), null);
            assert.equal((await ask('?k=x'))!.status, 404, 'a broken link is told so');
        }
    }
});

test('shared: the contact form and the newsletter use one relay, and no secret reaches a page', () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf-8');

    for (const handler of ['../src/lib/contact-form.ts', '../src/lib/newsletter.ts']) {
        assert.match(read(handler), /from '\.\/form-relay\.ts'/);
        assert.doesNotMatch(read(handler), /crypto\.subtle|AbortSignal|getReader\(/, `${handler} re-implements nothing of the relay`);
    }
    assert.doesNotMatch(read('../src/lib/blocks/newsletter-signup.ts'), /form-relay|FOUNDRY_/);
});
