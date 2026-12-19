/**
 * Contact form block: the parser, and a structural contract over the
 * four themes (same source-reading technique as
 * `theme-meta-search.test.ts`: the repo has no Astro-container
 * harness). What must hold in EVERY theme: a plain POST form that
 * works without a script, labelled fields, a honeypot hidden from
 * people and from assistive technology, both status lines, and no
 * address anywhere.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { CONTACT_FORM_SCRIPT, CONTACT_FORM_STYLE, CONTACT_SUBJECTS, parseContactForm } from '../src/lib/blocks/contact-form.ts';
import { parseKeyFacts } from '../src/lib/blocks/key-facts.ts';
import { CONTACT_FORM_PATHS } from '../src/lib/contact-paths.ts';
import type { PageBlock } from '../src/lib/foundry.ts';
import de from '../src/lib/i18n/de.ts';
import en from '../src/lib/i18n/en.ts';
import es from '../src/lib/i18n/es.ts';
import fr from '../src/lib/i18n/fr.ts';
import it from '../src/lib/i18n/it.ts';
import nl from '../src/lib/i18n/nl.ts';
import pt from '../src/lib/i18n/pt.ts';

const THEMES = ['basic', 'wp-classic', 'drupal-bartik', 'bootstrap-classic'] as const;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

function themeFile(theme: string, rel: string): string {
    return readFileSync(new URL(`../src/themes/${theme}/${rel}`, import.meta.url), 'utf-8');
}

function block(content: Record<string, unknown>, blockType = 'contact_form'): PageBlock {
    return { id: 7, block_type: blockType, position: 1, content, settings: {} } as unknown as PageBlock;
}

const PAYLOAD = {
    title: 'Write to us',
    intro: 'Give an address for the reply, pick a subject and write.',
    action: '/send-message',
    token: `f1.42.1797156000.${'a'.repeat(64)}`,
    honeypot: 'fq_a7',
    subjects: ['general', 'report_content', 'my_data'],
    limits: { name: 120, email: 254, message: 5000 },
};

test('parser: the API payload becomes the form, untouched', () => {
    const form = parseContactForm(block(PAYLOAD));

    assert.ok(form);
    assert.equal(form.title, 'Write to us');
    assert.equal(form.intro, PAYLOAD.intro);
    assert.equal(form.action, '/send-message');
    assert.equal(form.token, PAYLOAD.token);
    assert.equal(form.honeypot, 'fq_a7');
    assert.deepEqual(form.subjects, ['general', 'report_content', 'my_data']);
    assert.deepEqual(form.limits, { name: 120, email: 254, message: 5000 });
});

test('parser: the honeypot names mean nothing a browser could offer to fill', () => {
    const composer = readFileSync(new URL('../../app/Services/Forms/FormProtection.php', import.meta.url), 'utf-8');
    const names = [...composer.slice(composer.indexOf('HONEYPOT_FIELDS = [')).split('];')[0].matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]);

    assert.equal(names.length, 8);
    for (const name of names) {
        assert.match(name, /^[a-z]{2}_[a-z0-9]{2}$/, `${name}: two letters, two characters, no word`);
        assert.ok(parseContactForm(block({ ...PAYLOAD, honeypot: name })), `${name} is accepted by the block`);
        assert.doesNotMatch(name, /name|mail|phone|tel|address|company|org|title|url|web|city|zip|dept|ext|ref|code|subject|note/, name);
    }
});

test('parser: a form that could not be sent is not printed', () => {
    assert.equal(parseContactForm(block({ ...PAYLOAD, token: '' })), null, 'no token: the API has no signing secret');
    assert.equal(parseContactForm(block({ ...PAYLOAD, action: 'https://elsewhere.example/send' })), null, 'never posts off-site');
    assert.equal(parseContactForm(block({ ...PAYLOAD, action: '/fr/contact' })), null, 'only a path the server side answers');
    assert.equal(parseContactForm(block({ ...PAYLOAD, honeypot: 'x" onfocus="alert(1)' })), null);
    assert.equal(parseContactForm(block({ ...PAYLOAD, honeypot: undefined })), null);
    assert.equal(parseContactForm(block({ ...PAYLOAD, subjects: ['partnership'] })), null, 'no subject the dictionaries can label');
    assert.equal(parseContactForm(block({})), null);
});

test('parser: unknown subjects are dropped, missing limits fall back, every path is accepted', () => {
    const form = parseContactForm(block({ ...PAYLOAD, title: undefined, subjects: ['my_data', 'partnership', 'general'], limits: { name: -1 } }));

    assert.ok(form);
    assert.equal(form.title, undefined);
    assert.deepEqual(form.subjects, ['general', 'my_data'], 'in the dictionaries order');
    assert.deepEqual(form.limits, { name: 120, email: 254, message: 5000 });

    for (const path of CONTACT_FORM_PATHS) {
        assert.ok(parseContactForm(block({ ...PAYLOAD, action: `/${path}` })), path);
    }
});

test('styles: the honeypot is out of sight, and no address of the page can show "sent"', () => {
    assert.match(CONTACT_FORM_STYLE, /\[data-contact-alt\]\{position:absolute;left:-9999px/);
    assert.doesNotMatch(CONTACT_FORM_STYLE, /display:none/, 'not display:none, which the simplest bots skip');
    assert.doesNotMatch(CONTACT_FORM_STYLE, /:target/, 'a fragment anybody can link to confirms nothing');
});

/**
 * The block's script, run for real against a minimal page: a form, its
 * two status lines, and a fetch that answers what the test decides.
 */
function page(answer: () => Promise<{ status: number; json: () => Promise<unknown> }>) {
    const listeners: Record<string, (event: { preventDefault(): void }) => void> = {};
    const line = (name: string) => ({ name, hidden: true, focused: false, focus() { this.focused = true; } });
    const lines = { sent: line('sent'), error: line('error') };
    const button = { disabled: false };
    const calls: Array<{ url: string; init?: { method?: string; headers?: Record<string, string>; body?: unknown } }> = [];
    const fields: Record<string, { value: string }> = {
        token: { value: PAYLOAD.token },
        stamp: { value: '' },
        message: { value: 'Is the price still right?' },
    };
    const form = {
        hidden: false,
        wasReset: false,
        elements: fields,
        parentNode: { querySelector: (selector: string) => lines[/"(\w+)"/.exec(selector)![1] as 'sent' | 'error'] },
        getAttribute: () => '/send-message',
        querySelector: () => button,
        addEventListener: (type: string, listener: (event: { preventDefault(): void }) => void) => { listeners[type] = listener; },
        reset() { this.wasReset = true; },
    };
    const window = {
        FormData: class {},
        URLSearchParams: class {},
        fetch: (url: string, init?: Record<string, unknown>) => {
            calls.push({ url, init });
            return init?.method === 'POST'
                ? answer()
                : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ stamp: 's1.42.fresh' }) });
        },
    };
    new Function('document', 'window', 'fetch', 'FormData', 'URLSearchParams', CONTACT_FORM_SCRIPT)(
        { querySelectorAll: () => [form] }, window, window.fetch, window.FormData, window.URLSearchParams,
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

    return {
        form, fields, lines, button, calls,
        async focus() { listeners.focusin({ preventDefault() {} }); await settle(); },
        async submit() {
            let prevented = false;
            listeners.submit({ preventDefault() { prevented = true; } });
            const disabledWhileSending = button.disabled;
            await settle();
            return { prevented, disabledWhileSending };
        },
    };
}

test('script: a stamp is asked from this website when the form is first touched', async () => {
    const view = page(() => Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) }));

    await view.focus();
    await view.focus();

    assert.equal(view.calls.length, 1, 'asked once');
    assert.equal(view.calls[0].url, `/send-message?t=${encodeURIComponent(PAYLOAD.token)}`);
    assert.equal(view.fields.stamp.value, 's1.42.fresh');
    assert.doesNotMatch(CONTACT_FORM_SCRIPT, /https?:/, 'no third party');
});

test('script: "sent" is shown only on the explicit answer for this message', async () => {
    const view = page(() => Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) }));
    assert.equal(view.lines.sent.hidden, true, 'nothing is shown before a message is sent');

    const { prevented, disabledWhileSending } = await view.submit();

    assert.equal(prevented, true, 'sent by fetch: the page is not reloaded');
    assert.equal(disabledWhileSending, true, 'a second click cannot send it twice');
    const post = view.calls.at(-1)!;
    assert.equal(post.url, '/send-message');
    assert.equal(post.init?.method, 'POST');
    assert.equal(post.init?.headers?.Accept, 'application/json');
    assert.equal(view.lines.sent.hidden, false);
    assert.equal(view.lines.sent.focused, true, 'announced to a screen reader');
    assert.equal(view.lines.error.hidden, true);
    assert.equal(view.form.hidden, true);
    assert.equal(view.form.wasReset, true);
});

const NOT_SENT: Array<[string, () => Promise<{ status: number; json: () => Promise<unknown> }>]> = [
    ['refused (422)', () => Promise.resolve({ status: 422, json: () => Promise.resolve({ ok: false }) })],
    ['rate limited (429)', () => Promise.resolve({ status: 429, json: () => Promise.resolve({ ok: false }) })],
    ['a 200 that does not say ok', () => Promise.resolve({ status: 200, json: () => Promise.resolve({}) })],
    ['a 200 that is not JSON', () => Promise.resolve({ status: 200, json: () => Promise.reject(new SyntaxError('not json')) })],
    ['a 204 saying ok', () => Promise.resolve({ status: 204, json: () => Promise.resolve({ ok: true }) })],
    ['the network failing', () => Promise.reject(new TypeError('failed to fetch'))],
];

for (const [name, answer] of NOT_SENT) {
    test(`script: nothing the visitor typed is lost on ${name}`, async () => {
        const view = page(answer);
        await view.focus();

        await view.submit();

        assert.equal(view.lines.error.hidden, false, 'told it was not sent');
        assert.equal(view.lines.error.focused, true);
        assert.equal(view.lines.sent.hidden, true);
        assert.equal(view.form.hidden, false, 'the form stays');
        assert.equal(view.form.wasReset, false, 'with its text');
        assert.equal(view.fields.message.value, 'Is the price still right?');
        assert.equal(view.button.disabled, false, 'and can be sent again');
        assert.equal(view.fields.stamp.value, '', 'a used stamp is dropped: the retry is not refused as a replay');

        // The retry works, and replaces the notice.
        const calls = view.calls.length;
        await view.submit();
        assert.equal(view.calls.length, calls + 1);
    });
}

test('script: without fetch the form is left to post natively', async () => {
    const listeners: Record<string, (event: { preventDefault(): void }) => void> = {};
    const form = { elements: {}, addEventListener: (type: string, listener: (event: { preventDefault(): void }) => void) => { listeners[type] = listener; } };
    new Function('document', 'window', CONTACT_FORM_SCRIPT)({ querySelectorAll: () => [form] }, {});

    let prevented = false;
    listeners.submit({ preventDefault() { prevented = true; } });

    assert.equal(prevented, false);
});

test('dictionaries: every language labels every control and subject, with no address and no em dash', () => {
    for (const [locale, dictionary] of Object.entries({ en, fr, de, es, it, nl, pt })) {
        const labels = dictionary.contactForm;
        const strings = [...Object.values(labels).filter((value) => typeof value === 'string'), ...Object.values(labels.subjects)] as string[];

        assert.equal(strings.length, 16, locale);
        assert.deepEqual(Object.keys(labels.subjects), [...CONTACT_SUBJECTS], locale);
        for (const label of strings) {
            assert.ok(label.trim() !== '', locale);
            assert.doesNotMatch(label, EMAIL, locale);
            assert.doesNotMatch(label, /—|mailto:/, locale);
        }
    }
});

test('key facts: a fact links to a page of this website, never to an address', () => {
    const facts = (href: unknown) => parseKeyFacts(block({ facts: [{ label: 'Contact', value: 'Contact form', href }] }, 'key_facts')).facts[0];

    assert.equal(facts('/fr/contact').href, '/fr/contact');
    for (const href of ['mailto:someone@placeholder.invalid', 'https://elsewhere.example/', '//elsewhere.example', 'contact', 42, undefined]) {
        assert.equal(facts(href).href, undefined, String(href));
    }
});

for (const theme of THEMES) {
    const src = (): string => themeFile(theme, 'blocks/ContactForm.astro');
    /** The component without its docblock: only real markup is asserted on. */
    const markup = (): string => src().slice(src().indexOf('\n---\n', 4));

    test(`contact_form[${theme}]: one plain POST form to the API-given action`, () => {
        const forms = markup().match(/<form\s[^>]*>/g) ?? [];

        assert.equal(forms.length, 1);
        assert.match(forms[0], /method="post"/);
        assert.match(forms[0], /action=\{form\.action\}/, 'the action is the payload\'s, never hand-written');
        assert.doesNotMatch(forms[0], /target=|enctype=/);
        assert.match(markup(), /<button type="submit"/);
        assert.match(markup(), /\{form !== null && \(/, 'nothing is printed for a form that cannot be sent');
    });

    test(`contact_form[${theme}]: the four fields under their wire names, each with a label`, () => {
        for (const [id, name] of [['contact-name', 'name'], ['contact-email', 'email'], ['contact-subject', 'subject'], ['contact-message', 'message']]) {
            assert.match(markup(), new RegExp(`<label for="${id}"`), `${name} has a label`);
            assert.match(markup(), new RegExp(`id="${id}" name="${name}"`), `${name} keeps its wire name`);
        }
        assert.match(markup(), /<input type="email" id="contact-email" name="email" required/, 'the reply address is required');
        assert.doesNotMatch(markup(), /<input type="text" id="contact-name" name="name"[^>]*required/, 'the name is optional');
        assert.match(markup(), /<textarea id="contact-message" name="message" rows="8" required/);
        assert.match(markup(), /aria-describedby="contact-email-hint"/);
        assert.match(markup(), /maxlength=\{form\.limits\.(name|email|message)\}/);
        assert.match(markup(), /form\.subjects\.map/, 'the subjects offered are the payload\'s');
    });

    test(`contact_form[${theme}]: token, stamp, page and locale travel as hidden inputs`, () => {
        assert.match(markup(), /<input type="hidden" name="token" value=\{form\.token\} \/>/);
        assert.match(markup(), /<input type="hidden" name="stamp" value="" \/>/);
        assert.match(markup(), /<input type="hidden" name="page" value=\{Astro\.url\.pathname\} \/>/);
        assert.match(markup(), /<input type="hidden" name="locale" value=\{locale\} \/>/);
    });

    test(`contact_form[${theme}]: the honeypot is hidden from people and from assistive technology`, () => {
        const row = /<(\w+) data-contact-alt aria-hidden="true">([\s\S]*?)<\/\1>/.exec(markup());

        assert.ok(row, 'the honeypot row is aria-hidden and moved off-screen by the inline style');
        assert.match(row[2], /name=\{form\.honeypot\}/, 'its name is the website\'s own, from the payload');
        assert.match(row[2], /tabindex="-1"/, 'out of the tab order');
        assert.match(row[2], /autocomplete="off"/, 'a browser must not fill it');
        assert.match(row[2], /data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"/, 'nor a password manager');
        assert.doesNotMatch(row[2], /type="hidden"|required/);
        assert.match(markup(), /<style is:inline set:html=\{CONTACT_FORM_STYLE\}>/);
    });

    test(`contact_form[${theme}]: both outcomes have a line, hidden until the script shows one`, () => {
        const sent = /<p data-contact-status=\{CONTACT_STATUS_SENT\} role="status" tabindex="-1" hidden[^>]*>\{t\('contactForm\.sent'\)\}<\/p>/.exec(markup());
        const error = /<p data-contact-status=\{CONTACT_STATUS_ERROR\} role="alert" tabindex="-1" hidden[^>]*>\{t\('contactForm\.error'\)\}<\/p>/.exec(markup());

        assert.ok(sent && error, 'a status line for each outcome, hidden in the markup itself');
        assert.doesNotMatch(markup(), /id=\{?["']?contact-(sent|error)/, 'no fragment to link to');
        // Siblings of the form: the script looks them up from the form's parent.
        assert.ok(sent.index < markup().indexOf('<form ') && error.index < markup().indexOf('<form '));
    });

    test(`contact_form[${theme}]: chrome from the dictionaries, words from the API, no address`, () => {
        assert.match(markup(), /<Markdown text=\{form\.intro\}/, 'the intro is the API\'s sentence');
        for (const key of ['nameLabel', 'emailLabel', 'emailHint', 'subjectLabel', 'messageLabel', 'optional', 'required', 'submit', 'leaveEmpty']) {
            assert.match(markup(), new RegExp(`t\\('contactForm\\.${key}'\\)`), key);
        }
        assert.doesNotMatch(src(), /mailto:/);
        assert.doesNotMatch(src(), EMAIL);
        assert.doesNotMatch(markup(), /—/);
        // The only script is the shared progressive one.
        assert.deepEqual(markup().match(/<script[^>]*>/g), ['<script is:inline set:html={CONTACT_FORM_SCRIPT}>']);
    });

    test(`contact_form[${theme}]: registered in the theme's Block map`, () => {
        const blockMap = themeFile(theme, 'components/Block.astro');

        assert.match(blockMap, /import ContactForm from '\.\.\/blocks\/ContactForm\.astro';/);
        assert.match(blockMap, /contact_form: ContactForm,/);
    });

    test(`key_facts[${theme}]: a linked fact renders as a link`, () => {
        assert.match(themeFile(theme, 'blocks/KeyFacts.astro'), /f\.href \? <a href=\{f\.href\}/);
    });
}

test('wiring: the middleware and the worker routes use the shared path list', () => {
    const middleware = readFileSync(new URL('../src/middleware.ts', import.meta.url), 'utf-8');
    // The edge deployment's routing table and its worker (no Astro config involved).
    const edgeConfig = readFileSync(new URL('../src/lib/edge-config.ts', import.meta.url), 'utf-8');
    const worker = readFileSync(new URL('../src/edge/worker.ts', import.meta.url), 'utf-8');

    assert.match(middleware, /matchContactPath\(context\.url\.pathname\)/);
    assert.match(middleware, /isContact \? handleContactRequest : handleNewsletterRequest/);
    assert.ok(middleware.indexOf('matchContactPath(context.url.pathname)') < middleware.indexOf('Resolve which tenant'), 'dispatched before tenant resolution');
    assert.match(edgeConfig, /contactRouteIncludes\(\)/);
    assert.match(worker, /matchContactPath\(url\.pathname\)/);
});
