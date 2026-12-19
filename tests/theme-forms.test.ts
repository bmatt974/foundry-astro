/**
 * The two forms of every theme, from the HTML a visitor receives to
 * what the API is sent: the real components rendered, the real scripts
 * run on them, the real gateway answering, and only the API mocked.
 *
 *   - nothing a visitor or a crawler can fetch is common to two
 *     themes: no shared hook, script, style, address or hidden field;
 *   - each theme's own form is accepted and becomes the same normalized
 *     submission; another theme's is refused;
 *   - the visitor is told "sent" on the explicit answer only, with or
 *     without a script;
 *   - Drupal's markup has the names Drupal, Simplenews and Honeypot
 *     document.
 *
 * Run: `npm test`.
 */
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { __resetContactRateLimits } from '../src/lib/contact-form.ts';
import type { FormKind } from '../src/lib/forms/dialect.ts';
import { escapeHtml, seeOther } from '../src/lib/form-relay.ts';
import { handleFormRequest } from '../src/lib/forms/gateway.ts';
import { formDialectOf, formDialectTemplates } from '../src/lib/forms/registry.ts';
import { __resetNewsletterRateLimits } from '../src/lib/newsletter.ts';
import de from '../src/lib/i18n/de.ts';
import en from '../src/lib/i18n/en.ts';
import es from '../src/lib/i18n/es.ts';
import fr from '../src/lib/i18n/fr.ts';
import it from '../src/lib/i18n/it.ts';
import nl from '../src/lib/i18n/nl.ts';
import pt from '../src/lib/i18n/pt.ts';
import type { Dictionary } from '../src/lib/i18n/types.ts';
import { FakeElement, formData, parse } from './support/dom.ts';
import { TOKEN, WORDING } from './support/posted-form.ts';
import { createRenderer, type Renderer } from './support/render.ts';

const DICTIONARIES: Record<string, Dictionary> = { de, en, es, fr, it, nl, pt };
const THEMES = ['basic', 'wp-classic', 'drupal-bartik', 'bootstrap-classic'] as const;
type Theme = (typeof THEMES)[number];
const KINDS: FormKind[] = ['contact', 'newsletter'];
const ORIGIN = 'https://rome-billets.example';
const PAGE = '/fr/nous-ecrire';

const CONTACT = {
    id: 5, block_type: 'contact_form', position: 1, settings: {},
    content: { title: 'Nous écrire', intro: 'Laissez une adresse.', action: '/send-message', token: TOKEN, honeypot: 'fq_a7', subjects: ['general', 'report_content', 'my_data'], limits: { name: 120, email: 254, message: 5000 } },
};
const NEWSLETTER = {
    id: 7, block_type: 'newsletter_signup', position: 2, settings: {},
    content: { title: 'La lettre', intro: 'Les nouvelles de Rome.', partner_label: 'J’accepte aussi les offres de partenaires.', legal: 'Voir la [page vie privée](/fr/vie-privee).', action: '/list-signup', token: TOKEN, honeypot: 'fq_a7', wording: WORDING, limits: { email: 254 } },
};
const BLOCKS = { contact: { component: 'ContactForm', block: CONTACT }, newsletter: { component: 'NewsletterSignup', block: NEWSLETTER } };

const html = {} as Record<Theme, Record<FormKind | 'both', string>>;
let renderer: Renderer;

before(async () => {
    renderer = await createRenderer();
    const page = { url: `${ORIGIN}${PAGE}`, locale: 'fr' };
    for (const theme of THEMES) {
        html[theme] = {
            contact: await renderer.blocks(theme, [BLOCKS.contact], page),
            newsletter: await renderer.blocks(theme, [BLOCKS.newsletter], page),
            both: await renderer.blocks(theme, [BLOCKS.contact, BLOCKS.newsletter], page),
        };
    }
});
after(() => renderer?.close());

// ─── The API, mocked ───────────────────────────────────────────

const realFetch = globalThis.fetch;
let forwarded: Array<{ url: string; body: Record<string, unknown> }> = [];
let api: () => Response | Promise<Response>;

beforeEach(() => {
    forwarded = [];
    __resetContactRateLimits();
    __resetNewsletterRateLimits();
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1';
    process.env.FOUNDRY_CONTACT_SECRET = 'test-secret-not-a-real-one';
    api = () => new Response('{"status":"stored"}', { status: 200 });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        forwarded.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return api();
    }) as typeof fetch;
});
afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.FOUNDRY_API_URL;
    delete process.env.FOUNDRY_CONTACT_SECRET;
});

// ─── A visitor ─────────────────────────────────────────────────

function fill(theme: Theme, kind: FormKind, form: FakeElement): void {
    const names = formDialectOf(theme)[kind].fields as unknown as Record<string, string>;
    form.elements[names.email].value = 'visitor@placeholder.invalid';
    if (kind === 'contact') {
        form.elements[names.name].value = 'Jane';
        form.elements[names.message].value = 'Le prix est-il encore bon ?';
        if (formDialectOf(theme).contact.subjects === null) {
            form.elements[names.subject].value = 'Horaires';
        }
    } else {
        form.elements[names.partnerOffers].checked = true;
    }
}

function request(url: string, init: RequestInit = {}): { request: Request; url: URL } {
    const target = new URL(url, ORIGIN);
    const headers = new Headers(init.headers);
    if (init.method === 'POST') {
        headers.set('origin', ORIGIN);
    }

    return { url: target, request: new Request(target, { ...init, headers }) };
}

async function serve(theme: string, url: string, init?: RequestInit): Promise<Response | null> {
    return handleFormRequest({ ...request(url, init), template: theme });
}

/** The page with the theme's own script running, its requests answered by the gateway. */
function browse(theme: Theme, kind: FormKind, reply?: (url: string) => Promise<Response>) {
    const root = parse(html[theme][kind]);
    const form = root.querySelector('form')!;
    const calls: string[] = [];
    const send = async (url: string, init: RequestInit = {}): Promise<Response> => {
        calls.push(`${init.method ?? 'GET'} ${url}`);
        return reply && init.method === 'POST' && !String(init.body).includes('_triggering_element_name')
            ? reply(url)
            : (await serve(theme, url, init)) ?? new Response('<html>not found</html>', { status: 404 });
    };
    class FakeXhr {
        readyState = 0;
        status = 0;
        responseText = '';
        onreadystatechange: () => void = () => {};
        private headers: Record<string, string> = {};
        private target = { method: '', url: '' };
        open(method: string, url: string): void { this.target = { method, url }; }
        setRequestHeader(name: string, value: string): void { this.headers[name] = value; }
        send(body: string | null): void {
            send(this.target.url, { method: this.target.method, headers: this.headers, body })
                .then(async (response) => { this.responseText = await response.text(); this.status = response.status; })
                .catch(() => {})
                .finally(() => { this.readyState = 4; this.onreadystatechange(); });
        }
    }
    const PageFormData = function (element: FakeElement): FormData { return formData(element); };
    const window = { fetch: send, FormData: PageFormData, URLSearchParams, XMLHttpRequest: FakeXhr };
    new Function('document', 'window', 'fetch', 'FormData', script(theme))(root, window, send, PageFormData);
    const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 20); });

    return {
        form, calls, settle,
        /** What the page says now, where its theme says it. */
        said: () => outcome(theme, root),
        button: form.all().find((element) => element.getAttribute('type') === 'submit' || element.tag === 'button')!,
        stamp: form.elements[formDialectOf(theme)[kind].fields.stamp],
    };
}

/** The element of each theme that tells the outcome; null while it says nothing. */
function outcome(theme: Theme, root: FakeElement): FakeElement | null {
    const element = root.querySelector({
        basic: 'output',
        'wp-classic': 'form > .wpcf7-response-output',
        'drupal-bartik': '[data-drupal-messages] > .messages',
        'bootstrap-classic': '.alert',
    }[theme]);

    return element !== null && element.text !== '' ? element : null;
}

/** The words of a theme's forms in a language. */
const words = (theme: Theme, locale = 'fr'): Record<string, any> => DICTIONARIES[locale].themeForms[theme];

function script(theme: Theme): string {
    const src = /<script[^>]*\ssrc="([^"?]+)/.exec(html[theme].contact)![1];
    return readFileSync(new URL(`..${src}`, import.meta.url), 'utf-8');
}

const only = <T>(items: T[]): T => {
    assert.equal(items.length, 1);
    return items[0];
};

// ─── Nothing common to two themes ──────────────────────────────

test('every theme has a dialect', () => {
    assert.deepEqual([...formDialectTemplates()].sort(), [...THEMES].sort());
});

test('no shared marker is left in what is served', () => {
    for (const theme of THEMES) {
        for (const served of [html[theme].both, script(theme)]) {
            assert.doesNotMatch(served, /data-contact-|data-signup-|data-1p-ignore|data-lpignore|data-bwignore|data-form-type/, theme);
            assert.doesNotMatch(served, /name="(?:token|stamp|page|locale|wording|partner_offers|[a-z]{2}_[a-z0-9]{2})"/, theme);
            assert.doesNotMatch(served, /send-message|list-signup|foundry/i, theme);
            assert.doesNotMatch(served, /[fs]1\.42|eyJ/, `${theme}: no signed string in clear`);
            assert.doesNotMatch(served, /_wpcf7|mailchimp|netlify|formspree|jetpack|nonce|form_token/i, `${theme}: claims nothing we do not run`);
            assert.doesNotMatch(served, /mailto:|—/, theme);
        }
    }
});

test('no run of three elements is common to the forms of two themes', () => {
    /** An element as any crawler would describe it, whatever its classes, ids and names. A list of options counts once. */
    const shape = (element: FakeElement): string => [element.tag, ...['type', 'role', 'hidden'].filter((name) => element.hasAttribute(name)).map((name) => `${name}=${element.getAttribute(name)}`)].join(' ');
    const owners = new Map<string, string>();
    for (const theme of THEMES) {
        const own = new Set<string>();
        for (const kind of KINDS) {
            const section = parse(html[theme][kind]);
            const form = section.querySelector('form')!;
            const around = form.parentNode!.children;
            // The form, and what the theme puts right before and after it; not the API's own text.
            const shapes = [around[around.indexOf(form) - 1], form, ...form.all(), ...around.slice(around.indexOf(form) + 1, around.indexOf(form) + 2)]
                .filter((element) => element !== undefined && ![element, ...element.all()].some(({ text }) => /Laissez une adresse|Les nouvelles de Rome|page vie privée/.test(text)))
                .map(shape)
                .filter((one, index, all) => one !== 'option' || all[index - 1] !== 'option');
            shapes.slice(2).forEach((_, index) => own.add(shapes.slice(index, index + 3).join(' > ')));
        }
        for (const run of own) {
            assert.equal(owners.get(run), undefined, `${theme} and ${owners.get(run)}: ${run}`);
            owners.set(run, theme);
        }
    }
});

test('no sentence of the forms is common to two themes, in any language', async () => {
    const api = [CONTACT, NEWSLETTER].flatMap(({ content }) => Object.values(content)).filter((value) => typeof value === 'string');
    for (const locale of Object.keys(DICTIONARIES)) {
        const owners = new Map<string, string>();
        for (const theme of THEMES) {
            const served = await renderer.blocks(theme, [BLOCKS.contact, BLOCKS.newsletter], { url: `${ORIGIN}${PAGE}`, locale });
            const text = parse(served).all().flatMap((element) => [
                ...(element.tag === 'script' && element.text !== '' ? Object.values(JSON.parse(element.text)) as string[] : [element.text]),
                ...[...element.attributes].filter(([name]) => /^(?:data-(?!drupal)|placeholder|aria-label|title|value)/.test(name)).flatMap(([, value]) => (value.startsWith('{') ? Object.values(JSON.parse(value)) as string[] : [value])),
            ]);
            const said: Record<string, any> = words(theme, locale);
            // Whatever their length: what a crawler would look for first.
            const telling = [said.trap, said.errorBack, said.contact.sent, said.contact.error, said.contact.emailHint, said.newsletter.sent, said.newsletter.error, ...Object.values(said.contact.subjects ?? {})].filter(Boolean) as string[];
            const sentences = text.map((one) => one.replace(/\s+/g, ' ').trim())
                .filter((one) => one.split(' ').length >= 4 && !api.some((written) => one.includes(written) || written.replace(/\[|\]\([^)]*\)/g, '').includes(one)));
            for (const sentence of new Set([...telling, ...sentences])) {
                const key = sentence.toLowerCase().replace(/[.!]$/, '');
                assert.equal(owners.get(key), undefined, `${locale}, ${theme} and ${owners.get(key)}: ${sentence}`);
                owners.set(key, theme);
            }
        }
    }
});

test('no inline script or style, and no script file, is shared by two themes', () => {
    const inline = (theme: Theme): string[] => [...html[theme].both.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => match[2].trim()).filter(Boolean);
    const lines = (theme: Theme): string[] => script(theme).split('\n').map((line) => line.trim()).filter((line) => line.length >= 30);
    const seen = new Map<string, string>();

    for (const theme of THEMES) {
        // An inline block would be the first thing two themes end up sharing: there is none but Drupal's own settings.
        assert.deepEqual(inline(theme), theme === 'drupal-bartik' ? [JSON.stringify({ ajaxError: words(theme).contact.error })] : [], theme);
        for (const line of new Set(lines(theme))) {
            assert.equal(seen.get(line), undefined, `${theme} repeats a line of ${seen.get(line)}: ${line}`);
            seen.set(line, theme);
        }
    }
});

test('addresses, hidden fields, honeypots and ids are each theme\'s own', () => {
    const owners = new Map<string, string>();
    for (const theme of THEMES) {
        const root = parse(html[theme].both);
        const dialect = formDialectOf(theme);
        const own = new Set([
            ...root.querySelectorAll('form').map((form) => `action ${form.getAttribute('action')}`),
            ...root.querySelectorAll('input[type="hidden"]').map((field) => `hidden ${field.name}`),
            ...KINDS.map((kind) => `honeypot ${dialect[kind].fields.honeypot}`),
            ...root.all().filter((element) => element.hasAttribute('id') && element.tag !== 'h2').map((element) => `id ${element.getAttribute('id')}`),
            `receipt ${dialect.receiptParam}`,
            `button ${dialect.linkButton.name}=${dialect.linkButton.value}`,
        ]);
        for (const item of own) {
            assert.equal(owners.get(item), undefined, `${item}: ${theme} and ${owners.get(item)}`);
            owners.set(item, theme);
        }
    }
});

// ─── The form itself ───────────────────────────────────────────

for (const theme of THEMES) {
    test(`${theme}: two forms on a page have distinct ids, labels for every control, and one script`, () => {
        const root = parse(html[theme].both);
        const ids = root.all().map((element) => element.getAttribute('id')).filter((id) => id !== null);

        assert.equal(new Set(ids).size, ids.length, 'no id twice');
        for (const field of root.all().filter((element) => ['input', 'select', 'textarea'].includes(element.tag))) {
            if (['hidden', 'submit'].includes(field.getAttribute('type') ?? '')) {
                continue;
            }
            assert.ok(root.querySelector(`label[for="${field.getAttribute('id')}"]`), `${field.name} has a label`);
            const described = field.getAttribute('aria-describedby');
            assert.ok(described === null || ids.includes(described));
        }
        assert.equal(root.querySelectorAll('script[src]').length, 1);
        assert.ok(root.querySelectorAll('form').every((form) => form.getAttribute('method') === 'post'));
    });

    test(`${theme}: nothing is said before there is something to say; the honeypot is out of everybody's way`, () => {
        for (const kind of KINDS) {
            const root = parse(html[theme][kind]);
            assert.equal(outcome(theme, root), null);
            assert.equal(root.querySelectorAll('[role="status"],[role="alert"],[hidden]').length, 0, 'no message waits hidden in the page');
            assert.equal(root.all().some((element) => element.text.includes(words(theme)[kind].sent)), false);
            const trap = only(root.all().filter((element) => element.name === formDialectOf(theme)[kind].fields.honeypot));
            let hides = false;
            for (let element: FakeElement | null = trap; element; element = element.parentNode) {
                hides ||= element.getAttribute('aria-hidden') === 'true' || /display: none/.test(element.getAttribute('style') ?? '');
            }
            assert.ok(hides, 'not read to anybody');
            assert.equal(trap.getAttribute('autocomplete'), 'off');
            assert.notEqual(trap.getAttribute('type'), 'hidden');
            assert.equal(trap.hasAttribute('required'), false);
        }
    });

    test(`${theme}: the address is required, the name is not, the partner box is optional and never ticked`, () => {
        const { contact, newsletter } = formDialectOf(theme);
        const contactForm = parse(html[theme].contact).querySelector('form')!.elements;
        const signup = parse(html[theme].newsletter).querySelector('form')!;

        assert.equal(contactForm[contact.fields.email].hasAttribute('required'), true);
        assert.equal(contactForm[contact.fields.message].hasAttribute('required'), true);
        assert.equal(contactForm[contact.fields.name].hasAttribute('required'), false);
        assert.equal(signup.elements[newsletter.fields.email].hasAttribute('required'), true);
        const box = only(signup.querySelectorAll('input[type="checkbox"]'));
        assert.equal(box.name, newsletter.fields.partnerOffers);
        assert.equal(box.hasAttribute('checked') || box.hasAttribute('required'), false);
        assert.match(html[theme].newsletter, /J’accepte aussi les offres de partenaires\./, 'worded by the API');
        assert.doesNotMatch(script(theme), /checked/, 'the script never touches it');
    });

    // ─── With the theme's script ───────────────────────────────

    for (const kind of KINDS) {
        test(`${theme} ${kind}: the script sends a timed form, accepted and normalized`, async () => {
            const view = browse(theme, kind);
            fill(theme, kind, view.form);

            view.form.dispatch('focusin');
            view.form.dispatch('focusin');
            await view.settle();
            assert.equal(view.calls.length, 1, 'one stamp, asked on the first touch');
            assert.notEqual(view.stamp.value, '');

            assert.equal(view.form.dispatch('submit'), true, 'the page is not left');
            assert.equal(view.button.disabled, true, 'a second click cannot send it twice');
            view.form.dispatch('submit');
            await view.settle();

            const { url, body } = only(forwarded);
            assert.ok(url.endsWith(kind === 'contact' ? '/events/contact-messages' : '/events/newsletter/subscriptions'));
            assert.match(String(body.stamp), /^s1\.42\.\d+\.[a-f0-9]{24}\.[a-f0-9]{64}$/);
            assert.deepEqual([body.token, body.page, body.locale, body.host], [TOKEN, PAGE, 'fr', 'rome-billets.example']);
            assert.deepEqual(body.fields, kind === 'contact'
                ? {
                    name: 'Jane',
                    email: 'visitor@placeholder.invalid',
                    subject: 'general',
                    message: theme === 'drupal-bartik' ? 'Horaires\n\nLe prix est-il encore bon ?' : 'Le prix est-il encore bon ?',
                    fq_a7: '',
                }
                : { email: 'visitor@placeholder.invalid', fq_a7: '', partner_offers: '1' });
            if (kind === 'newsletter') {
                assert.equal(body.wording, WORDING, 'the consent texts, exactly as sealed');
            }

            const said = view.said()!;
            assert.equal(said.text, words(theme)[kind].sent);
            assert.equal(said.focused && said.getAttribute('tabindex') === '-1', true, 'the focus moves to it');
            assert.ok(said.tag === 'output' || said.getAttribute('role') === 'status', 'announced');
            assert.equal(said.hasAttribute('aria-hidden'), false);
            assert.equal(view.form.wasReset, true);
            // Contact Form 7 leaves the emptied form there: its answer is inside.
            assert.equal(view.form.hidden, theme !== 'wp-classic');
        });

        test(`${theme} ${kind}: the script never says "sent" without the explicit answer, and keeps the text`, async () => {
            const failures: Array<[string, (() => Response) | null, ((url: string) => Promise<Response>)?]> = [
                ['refused', () => new Response('{"reason":"too_fast"}', { status: 422 })],
                ['rate limited', () => new Response('{}', { status: 429 })],
                ['an outage', () => new Response('down', { status: 503 })],
                ['a web page', null, async () => new Response('<html>Sign in</html>', { status: 200 })],
                ['another JSON', null, async () => new Response('{"ok":true}', { status: 200 })],
                ['an empty list', null, async () => new Response('[]', { status: 200 })],
                ['an empty 204', null, async () => new Response(null, { status: 204 })],
                ['no network', null, async () => { throw new TypeError('failed to fetch'); }],
            ];
            for (const [name, answer, reply] of failures) {
                __resetContactRateLimits();
                __resetNewsletterRateLimits();
                api = answer ?? api;
                const view = browse(theme, kind, reply);
                fill(theme, kind, view.form);
                view.form.dispatch('focusin');
                await view.settle();
                view.form.dispatch('submit');
                await view.settle();

                const said = view.said()!;
                assert.equal(said.text, theme === 'drupal-bartik' ? words(theme).contact.error : words(theme)[kind].error, name);
                assert.equal(said.focused, true, name);
                assert.ok(said.tag === 'output' || said.getAttribute('role') === 'alert', name);
                assert.equal(said.hasAttribute('aria-hidden'), false, name);
                assert.equal(view.form.hidden || view.form.wasReset, false, `${name}: the form stays with its text`);
                assert.equal(view.button.disabled, false, `${name}: it can be sent again`);
                assert.equal(view.stamp.value, '', `${name}: a used stamp is dropped`);
            }
        });

        // ─── Without any script ────────────────────────────────

        test(`${theme} ${kind}: without a script the browser posts it and reads a page of the theme`, async () => {
            const form = parse(html[theme][kind]).querySelector('form')!;
            fill(theme, kind, form);
            const post = (): Promise<Response | null> => serve(theme, form.getAttribute('action')!, { method: 'POST', body: new URLSearchParams(formData(form) as never) });

            const stored = (await post())!;
            assert.equal(stored.status, 303);
            assert.equal(only(forwarded).body.stamp, null, 'no stamp: the API weighs its absence');
            const confirmation = (await serve(theme, stored.headers.get('location')!))!;
            const page = await confirmation.text();
            assert.equal(confirmation.status, 200);
            assert.match(page, /role="status"/);
            assert.match(page, new RegExp(`<a href="${PAGE}">`), 'and a way back to the page');
            assert.equal(confirmation.headers.get('cache-control'), 'no-store');
            assert.equal(confirmation.headers.get('x-robots-tag'), 'noindex');

            api = () => new Response('{"reason":"too_fast"}', { status: 422 });
            const refused = (await post())!;
            const said = await refused.text();
            assert.equal(refused.status, 422);
            assert.match(said, /role="alert"/);
            assert.ok(said.includes(escapeHtml(words(theme).errorBack)) && said.includes(escapeHtml(words(theme)[kind].error)));
            assert.ok(page.includes(escapeHtml(words(theme).back)) && page.includes(escapeHtml(words(theme)[kind].sent)));
            assert.doesNotMatch(said + page, /too_fast|—/);
        });

        test(`${theme} ${kind}: another theme's form is refused, and nothing is forwarded`, async () => {
            for (const other of THEMES.filter((candidate) => candidate !== theme)) {
                const form = parse(html[other][kind]).querySelector('form')!;
                fill(other, kind, form);
                const body = new URLSearchParams(formData(form) as never);

                const elsewhere = await serve(theme, form.getAttribute('action')!, { method: 'POST', body });
                assert.ok(elsewhere === null || elsewhere.status === 422, `${other}'s address`);
                const here = await serve(theme, formDialectOf(theme)[kind].path ?? PAGE, { method: 'POST', body });
                assert.equal(here?.status, formDialectOf(theme)[kind].path === null ? undefined : 422, `${other}'s fields on ${theme}'s address`);
            }
            assert.equal(forwarded.length, 0);
        });
    }
}

test('every theme: a browser the script cannot send with submits the form itself', () => {
    const whole = { fetch: () => assert.fail('nothing is sent'), FormData: class {}, URLSearchParams, XMLHttpRequest: class { open(): void { assert.fail('nothing is sent'); } } };
    for (const theme of THEMES) {
        for (const kind of KINDS) {
            for (const missing of [['fetch', 'XMLHttpRequest'], ['FormData'], ['URLSearchParams'], Object.keys(whole)]) {
                const window = Object.fromEntries(Object.entries(whole).filter(([name]) => !missing.includes(name)));
                const root = parse(html[theme][kind]);
                const form = root.querySelector('form')!;
                new Function('document', 'window', 'fetch', 'FormData', 'URLSearchParams', 'XMLHttpRequest', script(theme))(root, window, window.fetch, window.FormData, window.URLSearchParams, window.XMLHttpRequest);
                if (missing.includes('fetch')) {
                    form.dispatch('focusin');
                }
                assert.equal(form.dispatch('submit'), false, `${theme} ${kind} without ${missing}`);
            }
        }
    }
});

test('the pages outside the website share no line between themes', () => {
    const seen = new Map<string, string>();
    for (const theme of THEMES) {
        const page = formDialectOf(theme).page({ ok: true, sentence: 'S', status: 200, locale: 'fr', extra: '' });
        for (const line of new Set(page.split('\n').map((text) => text.trim()).filter((text) => text.includes('class=') || text.includes('{')))) {
            assert.equal(seen.get(line), undefined, `${line}: ${theme} and ${seen.get(line)}`);
            seen.set(line, theme);
        }
    }
});

// ─── Consent ───────────────────────────────────────────────────

for (const theme of THEMES) {
    test(`${theme} newsletter: only the ticked box is consent to partner offers`, async () => {
        const { path, fields } = formDialectOf(theme).newsletter;
        const ticked = parse(html[theme].newsletter).querySelector('input[type="checkbox"]')!.value;
        const signUp = async (boxes: string[]): Promise<Record<string, string>> => {
            __resetNewsletterRateLimits();
            const form = parse(html[theme].newsletter).querySelector('form')!;
            form.elements[fields.email].value = 'visitor@placeholder.invalid';
            const body = new URLSearchParams(formData(form) as never);
            boxes.forEach((value) => body.append(fields.partnerOffers, value));
            assert.equal((await serve(theme, path ?? PAGE, { method: 'POST', body }))!.status, 303, 'the address alone subscribes');

            return forwarded.at(-1)!.body.fields as Record<string, string>;
        };

        assert.equal((await signUp([ticked])).partner_offers, '1');
        for (const boxes of [[], [''], ['0'], ['false'], ['off'], ['no'], ['null'], ['undefined'], [' '], ['on'], ['true'], [ticked + ' '], [ticked + '0'], ['0', ticked], [ticked, '0'], [ticked, ticked]]) {
            assert.equal('partner_offers' in (await signUp(boxes)), false, JSON.stringify(boxes));
        }
    });
}

// ─── What is not a form's ──────────────────────────────────────

test('drupal-bartik: a POST that is not one of its forms is left untouched, body included', async () => {
    const form = parse(html['drupal-bartik'].contact).querySelector('form')!;
    const marked = { form_id: 'contact_message_feedback_form' };
    const others: Array<[string, Record<string, string>]> = [
        ['no field of ours', { q: 'rome' }],
        ['another form id', { ...Object.fromEntries(formData(form) as never), form_id: 'user_login_form' }],
        ['our form id alone', marked],
        ['our form id with an invented build id', { ...marked, form_build_id: 'form-abcdef' }],
        ['a stamp asked for nothing', { _triggering_element_name: 'honeypot_time', form_build_id: 'form-x' }],
    ];
    for (const [name, fields] of others) {
        for (const origin of [ORIGIN, 'https://elsewhere.example']) {
            const url = new URL('/fr/colisee', ORIGIN);
            const original = new Request(url, { method: 'POST', headers: { origin }, body: new URLSearchParams(fields) });
            assert.equal(await handleFormRequest({ request: original, url, template: 'drupal-bartik' }), null, name);
            assert.equal(await original.text(), new URLSearchParams(fields).toString(), `${name}: whoever answers can still read it`);
        }
    }
    const big = new URL('/fr/colisee', ORIGIN);
    assert.equal(await handleFormRequest({ request: new Request(big, { method: 'POST', body: new URLSearchParams({ a: 'x'.repeat(100_000) }) }), url: big, template: 'drupal-bartik' }), null, 'too large for a form of ours');
    assert.equal(forwarded.length, 0);
});

test('drupal-bartik: a `message` query is the page\'s own, unless it is a receipt of ours', async () => {
    for (const query of ['?message=hello', '?message=', '?message=AAAA', '?k=x', '?form_id=contact_message_feedback_form']) {
        assert.equal(await serve('drupal-bartik', `/fr/colisee${query}`), null, query);
    }
});

test('a receipt opens the confirmation where its form posts, and nowhere else', async () => {
    for (const theme of THEMES) {
        const receipts = {} as Record<FormKind, string>;
        for (const kind of KINDS) {
            const form = parse(html[theme][kind]).querySelector('form')!;
            fill(theme, kind, form);
            const stored = (await serve(theme, form.getAttribute('action')!, { method: 'POST', body: new URLSearchParams(formData(form) as never) }))!;
            receipts[kind] = new URL(stored.headers.get('location')!, ORIGIN).search;
        }
        for (const kind of KINDS) {
            const own = formDialectOf(theme)[kind].path ?? PAGE;
            assert.equal((await serve(theme, `${own}${receipts[kind]}`))!.status, 200);
            assert.equal((await serve(theme, `${own}/${receipts[kind]}`))!.status, 200, 'the other spelling of the same address');
            const others = ['/fr/colisee', '/', formDialectOf(theme)[kind === 'contact' ? 'newsletter' : 'contact'].path ?? PAGE];
            for (const elsewhere of others) {
                const answer = await serve(theme, `${elsewhere}${receipts[kind]}`);
                assert.ok(answer === null || answer.headers.get('location') === '/', `${theme} ${kind} receipt on ${elsewhere}`);
            }
        }
    }
});

test('no address can turn a form into a redirect to another website', async () => {
    for (const theme of THEMES) {
        for (const kind of KINDS) {
            const path = formDialectOf(theme)[kind].path ?? PAGE;
            for (const pathname of [`//elsewhere.example${path}`, `/${path}`, '//elsewhere.example', `///elsewhere.example${path}`, '//list-signup']) {
                for (const query of ['', `?${formDialectOf(theme).receiptParam}=x`, '?k=x']) {
                    __resetContactRateLimits();
                    __resetNewsletterRateLimits();
                    const form = parse(html[theme][kind]).querySelector('form')!;
                    fill(theme, kind, form);
                    const url = new URL(ORIGIN + pathname + query);
                    for (const init of [{ method: 'POST', body: new URLSearchParams(formData(form) as never) }, {}]) {
                        const response = await handleFormRequest({ request: new Request(url, init), url, template: theme });
                        assert.equal(response, null, `${theme} ${pathname}${query}`);
                    }
                }
            }
        }
    }
    assert.equal(seeOther('//elsewhere.example/').headers.get('location'), '/');
    assert.equal(seeOther('/\\elsewhere.example/').headers.get('location'), '/');
    assert.equal(seeOther('https://elsewhere.example/').headers.get('location'), '/');
    assert.equal(seeOther('/fr/contact?message=x').headers.get('location'), '/fr/contact?message=x');
});

// ─── Drupal ────────────────────────────────────────────────────

test('drupal-bartik contact: the documented form of the Contact and Honeypot modules', () => {
    const form = parse(html['drupal-bartik'].contact).querySelector('form')!;

    assert.equal(form.getAttribute('id'), 'contact-message-feedback-form');
    assert.equal(form.getAttribute('data-drupal-selector'), 'contact-message-feedback-form');
    assert.equal(form.getAttribute('action'), PAGE, 'posts to the page it is on');
    assert.equal(form.getAttribute('accept-charset'), 'UTF-8');
    assert.deepEqual(form.all().filter((field) => field.name !== '').map((field) => [field.name, field.getAttribute('id'), field.getAttribute('type') ?? field.tag]), [
        ['name', 'edit-name', 'text'],
        ['mail', 'edit-mail', 'email'],
        ['subject[0][value]', 'edit-subject-0-value', 'text'],
        ['message[0][value]', 'edit-message-0-value', 'textarea'],
        ['form_build_id', null, 'hidden'],
        ['form_id', null, 'hidden'],
        ['honeypot_time', null, 'hidden'],
        ['op', 'edit-submit', 'submit'],
        ['url', 'edit-url', 'text'],
    ]);
    const fields = form.elements;
    assert.equal(fields.form_id.value, 'contact_message_feedback_form');
    assert.match(fields.form_build_id.value, /^form-[A-Za-z0-9_-]+$/);
    assert.equal(fields.honeypot_time.value, '', 'a static page has no time of its own');
    assert.equal(fields['subject[0][value]'].getAttribute('maxlength'), '100');
    assert.equal(form.querySelectorAll('select').length, 0);
    assert.ok(form.querySelector('.url-textfield'));
});

test('drupal-bartik newsletter: the documented form of the Simplenews block', () => {
    const form = parse(html['drupal-bartik'].newsletter).querySelector('form')!;

    assert.equal(form.getAttribute('id'), 'simplenews-subscriptions-block-7');
    assert.ok(form.classList.contains('simplenews-subscriber-form'));
    assert.deepEqual(form.all().map((field) => field.name).filter(Boolean), [
        'mail[0][value]', 'subscriptions[partners]', 'form_build_id', 'form_id', 'consent', 'honeypot_time', 'op', 'url',
    ]);
    assert.equal(form.elements.form_id.value, 'simplenews_subscriptions_block_7');
});

test('drupal-bartik newsletter: one address for every page, which knows the page the visitor came from', async () => {
    const form = parse(html['drupal-bartik'].newsletter).querySelector('form')!;
    const action = form.getAttribute('action')!;
    assert.equal(action, '/newsletter/subscriptions');
    fill('drupal-bartik', 'newsletter', form);
    const body = new URLSearchParams(formData(form) as never);

    const sent = (await serve('drupal-bartik', action, { method: 'POST', body }))!;
    assert.equal(sent.status, 303);
    const location = sent.headers.get('location')!;
    assert.ok(location.startsWith(`${action}?message=`));
    assert.equal(forwarded.at(-1)!.body.page, PAGE);
    assert.ok((await (await serve('drupal-bartik', location))!.text()).includes(`href="${PAGE}"`), 'the confirmation leads back to that page');

    assert.equal(await serve('drupal-bartik', PAGE, { method: 'POST', body }), null, 'the page itself no longer takes it');
    assert.equal(await serve('drupal-bartik', action), null, 'opened by hand, the address is no page');
    assert.equal((await serve('drupal-bartik', action, { method: 'POST', body: new URLSearchParams({ q: 'x' }) }))!.status, 422);
    assert.equal(forwarded.length, 1);
});

test('drupal-bartik: a second form on the page numbers its ids as Drupal does', () => {
    const ids = parse(html['drupal-bartik'].both).all().map((element) => element.getAttribute('id'));

    assert.ok(ids.includes('edit-url') && ids.includes('edit-url--2') && ids.includes('edit-actions--2'));
});

test('drupal-bartik: the script is answered in Drupal\'s AJAX commands', async () => {
    const form = parse(html['drupal-bartik'].contact).querySelector('form')!;
    fill('drupal-bartik', 'contact', form);
    const ajax = async (body: URLSearchParams): Promise<Array<Record<string, unknown>>> =>
        (await serve('drupal-bartik', `${PAGE}?_wrapper_format=drupal_ajax`, { method: 'POST', body }))!.json();

    const [stamped] = await ajax(new URLSearchParams({ form_build_id: form.elements.form_build_id.value, form_id: form.elements.form_id.value, _triggering_element_name: 'honeypot_time' }));
    assert.equal(stamped.command, 'invoke');
    assert.match((stamped.args as string[])[0], /^\d{10}\|[A-Za-z0-9_-]+$/, "Honeypot's time, then its signature");

    const [message] = await ajax(new URLSearchParams(formData(form) as never));
    assert.equal(message.command, 'message');
    assert.deepEqual(message.messageOptions, { type: 'status' });
});
