/**
 * Newsletter sign-up block: the parser, the progressive script, and a
 * structural contract over the four themes (source reading, like
 * `theme-contact-form.test.ts`). What must hold in EVERY theme: a
 * plain POST form that works without a script, one required address,
 * ONE partner-offers box that is optional and never ticked, the words
 * a visitor agrees to taken from the API and posted back sealed, a
 * honeypot hidden from people and assistive technology.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { NEWSLETTER_SIGNUP_SCRIPT, NEWSLETTER_SIGNUP_STYLE, parseNewsletterSignup } from '../src/lib/blocks/newsletter-signup.ts';
import type { PageBlock } from '../src/lib/foundry.ts';
import de from '../src/lib/i18n/de.ts';
import en from '../src/lib/i18n/en.ts';
import es from '../src/lib/i18n/es.ts';
import fr from '../src/lib/i18n/fr.ts';
import it from '../src/lib/i18n/it.ts';
import nl from '../src/lib/i18n/nl.ts';
import pt from '../src/lib/i18n/pt.ts';
import { NEWSLETTER_PATHS, NEWSLETTER_STATUS_ERROR, NEWSLETTER_STATUS_PENDING } from '../src/lib/newsletter-paths.ts';

const THEMES = ['basic', 'wp-classic', 'drupal-bartik', 'bootstrap-classic'] as const;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

function themeFile(theme: string, rel: string): string {
    return readFileSync(new URL(`../src/themes/${theme}/${rel}`, import.meta.url), 'utf-8');
}

function block(content: Record<string, unknown>, id = 7): PageBlock {
    return { id, block_type: 'newsletter_signup', position: 1, content, settings: {} } as unknown as PageBlock;
}

const PAYLOAD = {
    title: 'The newsletter',
    intro: 'Get the news of Rome Billets by email.',
    partner_label: 'I also agree to receive offers from partners, sent by Rome Billets.',
    legal: 'A link in an email confirms your address. See the [privacy page](/en/privacy).',
    action: '/list-signup',
    token: `f1.42.1797156000.${'a'.repeat(64)}`,
    honeypot: 'fq_a7',
    wording: `eyJsYW5ndWFnZSI6ImVuIn0.${'b'.repeat(64)}`,
    limits: { email: 254 },
};

test('parser: the API payload becomes the form, untouched', () => {
    const form = parseNewsletterSignup(block(PAYLOAD));

    assert.ok(form);
    assert.equal(form.title, PAYLOAD.title);
    assert.equal(form.intro, PAYLOAD.intro);
    assert.equal(form.partnerLabel, PAYLOAD.partner_label);
    assert.equal(form.legal, PAYLOAD.legal);
    assert.equal(form.action, '/list-signup');
    assert.equal(form.token, PAYLOAD.token);
    assert.equal(form.honeypot, 'fq_a7');
    assert.equal(form.wording, PAYLOAD.wording);
    assert.deepEqual(form.limits, { email: 254 });
    assert.equal(form.uid, '7');
    assert.notEqual(parseNewsletterSignup(block(PAYLOAD, 8))!.uid, form.uid, 'two blocks on one page do not share their ids');
});

test('parser: a sign-up that could not be sent, or whose consent could not be proven, is not printed', () => {
    assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, token: '' })), null, 'no token: the API has no signing secret');
    assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, action: 'https://elsewhere.example/join' })), null, 'never posts off-site');
    assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, action: '/send-message' })), null, 'not the contact form\'s path');
    assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, honeypot: 'x" onfocus="alert(1)' })), null);
    for (const missing of ['wording', 'intro', 'partner_label', 'legal', 'honeypot']) {
        assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, [missing]: undefined })), null, missing);
        assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, [missing]: '  ' })), null, missing);
    }
    assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, wording: 'not sealed' })), null);
    assert.equal(parseNewsletterSignup(block({})), null);

    // Presentation only may be missing.
    const bare = parseNewsletterSignup(block({ ...PAYLOAD, title: undefined, limits: undefined }));
    assert.ok(bare);
    assert.equal(bare.title, undefined);
    assert.deepEqual(bare.limits, { email: 254 });
    for (const path of NEWSLETTER_PATHS) {
        assert.ok(parseNewsletterSignup(block({ ...PAYLOAD, action: `/${path}` })), path);
    }
});

test('styles: the honeypot is out of sight, and no address of the page can show an outcome', () => {
    assert.match(NEWSLETTER_SIGNUP_STYLE, /\[data-signup-alt\]\{position:absolute;left:-9999px/);
    assert.doesNotMatch(NEWSLETTER_SIGNUP_STYLE, /display:none|:target/);
});

/** The block's script, run for real against a minimal page. */
function page(answer: () => Promise<{ status: number; json: () => Promise<unknown> }>) {
    const listeners: Record<string, (event: { preventDefault(): void }) => void> = {};
    const line = (name: string) => ({ name, hidden: true, focused: false, focus() { this.focused = true; } });
    const lines = { pending: line('pending'), error: line('error') };
    const button = { disabled: false };
    const calls: Array<{ url: string; init?: { method?: string; headers?: Record<string, string> } }> = [];
    const fields: Record<string, { value: string; checked?: boolean }> = {
        token: { value: PAYLOAD.token },
        stamp: { value: '' },
        email: { value: 'reader@placeholder.invalid' },
        partner_offers: { value: '1', checked: true },
    };
    const form = {
        hidden: false,
        wasReset: false,
        elements: fields,
        parentNode: { querySelector: (selector: string) => lines[/"(\w+)"/.exec(selector)![1] as 'pending' | 'error'] },
        getAttribute: () => '/list-signup',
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
    new Function('document', 'window', 'fetch', 'FormData', 'URLSearchParams', NEWSLETTER_SIGNUP_SCRIPT)(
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
    assert.equal(view.calls[0].url, `/list-signup?t=${encodeURIComponent(PAYLOAD.token)}`);
    assert.equal(view.fields.stamp.value, 's1.42.fresh');
    assert.doesNotMatch(NEWSLETTER_SIGNUP_SCRIPT, /https?:/, 'no third party');
    assert.doesNotMatch(NEWSLETTER_SIGNUP_SCRIPT, /checked/, 'the script never touches the box');
});

test('script: "check your inbox" is shown only on the explicit answer for this request', async () => {
    const view = page(() => Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) }));

    const { prevented, disabledWhileSending } = await view.submit();

    assert.equal(prevented, true, 'sent by fetch: the page is not reloaded');
    assert.equal(disabledWhileSending, true, 'a second click cannot send it twice');
    const post = view.calls.at(-1)!;
    assert.equal(post.url, '/list-signup');
    assert.equal(post.init?.method, 'POST');
    assert.equal(post.init?.headers?.Accept, 'application/json');
    assert.equal(view.lines.pending.hidden, false);
    assert.equal(view.lines.pending.focused, true, 'announced to a screen reader');
    assert.equal(view.lines.error.hidden, true);
    assert.equal(view.form.hidden, true);
});

const REFUSED: Array<[string, () => Promise<{ status: number; json: () => Promise<unknown> }>]> = [
    ['refused (422)', () => Promise.resolve({ status: 422, json: () => Promise.resolve({ ok: false }) })],
    ['rate limited (429)', () => Promise.resolve({ status: 429, json: () => Promise.resolve({ ok: false }) })],
    ['a 200 that does not say ok', () => Promise.resolve({ status: 200, json: () => Promise.resolve({}) })],
    ['a 200 that is not JSON', () => Promise.resolve({ status: 200, json: () => Promise.reject(new SyntaxError('not json')) })],
    ['the network failing', () => Promise.reject(new TypeError('failed to fetch'))],
];

for (const [name, answer] of REFUSED) {
    test(`script: the field and the box are kept on ${name}`, async () => {
        const view = page(answer);
        await view.focus();

        await view.submit();

        assert.equal(view.lines.error.hidden, false, 'told it was not taken');
        assert.equal(view.lines.error.focused, true);
        assert.equal(view.lines.pending.hidden, true);
        assert.equal(view.form.hidden, false, 'the form stays');
        assert.equal(view.form.wasReset, false);
        assert.equal(view.fields.email.value, 'reader@placeholder.invalid', 'with the address typed');
        assert.equal(view.fields.partner_offers.checked, true, 'and the box as the visitor left it');
        assert.equal(view.button.disabled, false, 'and can be sent again');
        assert.equal(view.fields.stamp.value, '', 'a used stamp is dropped');

        const calls = view.calls.length;
        await view.submit();
        assert.equal(view.calls.length, calls + 1);
    });
}

test('script: without fetch the form is left to post natively', () => {
    const listeners: Record<string, (event: { preventDefault(): void }) => void> = {};
    const form = { elements: {}, addEventListener: (type: string, listener: (event: { preventDefault(): void }) => void) => { listeners[type] = listener; } };
    new Function('document', 'window', NEWSLETTER_SIGNUP_SCRIPT)({ querySelectorAll: () => [form] }, {});

    let prevented = false;
    listeners.submit({ preventDefault() { prevented = true; } });

    assert.equal(prevented, false);
});

test('dictionaries: every language labels the controls and the outcomes, and writes no consent', () => {
    const keys = ['emailLabel', 'required', 'optional', 'submit', 'pending', 'error', 'errorBack', 'leaveEmpty', 'confirmPrompt', 'confirmButton', 'unsubscribePrompt', 'unsubscribeButton', 'partnerWithdrawPrompt', 'partnerWithdrawButton', 'partnersIncluded', 'partnersNotIncluded', 'partnerWithdrawLink', 'confirmed', 'unsubscribed', 'partnerWithdrawn', 'invalidLink', 'back'];

    for (const [locale, dictionary] of Object.entries({ en, fr, de, es, it, nl, pt })) {
        const labels = dictionary.newsletterSignup as Record<string, string>;

        assert.deepEqual(Object.keys(labels), keys, locale);
        for (const [key, label] of Object.entries(labels)) {
            assert.ok(label.trim() !== '', `${locale}.${key}`);
            assert.doesNotMatch(label, EMAIL, `${locale}.${key}`);
            assert.doesNotMatch(label, /—|mailto:/, `${locale}.${key}`);
        }
        // What is agreed to is the API's: no dictionary key could hold it.
        assert.ok(!keys.some((key) => /partnerLabel|consent|legal|intro/i.test(key)));
        assert.notEqual(labels.unsubscribed, labels.partnerWithdrawn, locale);
        assert.notEqual(labels.partnersIncluded, labels.partnersNotIncluded, locale);
        assert.equal(new Set([labels.confirmButton, labels.unsubscribeButton, labels.partnerWithdrawButton]).size, 3, `${locale}: a button says what it does`);
        if (locale !== 'en') {
            assert.notEqual(labels.pending, en.newsletterSignup.pending, `${locale} is translated`);
        }
    }
});

for (const theme of THEMES) {
    const src = (): string => themeFile(theme, 'blocks/NewsletterSignup.astro');
    /** The component without its docblock: only real markup is asserted on. */
    const markup = (): string => src().slice(src().indexOf('\n---\n', 4));

    test(`newsletter_signup[${theme}]: one plain POST form to the API-given action`, () => {
        const forms = markup().match(/<form\s[^>]*>/g) ?? [];

        assert.equal(forms.length, 1);
        assert.match(forms[0], /method="post"/);
        assert.match(forms[0], /action=\{form\.action\}/, 'the action is the payload\'s, never hand-written');
        assert.match(forms[0], /data-signup-form/);
        assert.doesNotMatch(forms[0], /target=|enctype=/);
        assert.match(markup(), /<button type="submit"/);
        assert.match(markup(), /\{form !== null && \(/, 'nothing is printed for a form that cannot be sent');
    });

    test(`newsletter_signup[${theme}]: an address, required, and nothing else asked`, () => {
        assert.match(markup(), /<label for=\{`signup-email-\$\{form\.uid\}`\}/);
        assert.match(markup(), /<input type="email" id=\{`signup-email-\$\{form\.uid\}`\} name="email" required maxlength=\{form\.limits\.email\} autocomplete="email"/);
        assert.deepEqual(
            (markup().match(/<(?:input|select|textarea)[^>]*\sname=(?:"[^"]+"|\{[^}]+\})/g) ?? []).map((field) => /name=(?:"([^"]+)"|\{([^}]+)\})/.exec(field)!.slice(1).find(Boolean)),
            ['token', 'stamp', 'page', 'locale', 'wording', 'email', 'form.honeypot', 'partner_offers'],
        );
    });

    test(`newsletter_signup[${theme}]: ONE partner-offers box, optional, never ticked, worded by the API`, () => {
        const boxes = markup().match(/<input type="checkbox"[^>]*>/g) ?? [];

        assert.equal(boxes.length, 1);
        assert.match(boxes[0], /name="partner_offers" value="1"/);
        assert.doesNotMatch(boxes[0], /checked|required/, 'unticked by default, and the address alone subscribes');
        assert.doesNotMatch(markup(), /\bchecked\b/);
        assert.match(markup(), /<label for=\{`signup-partners-\$\{form\.uid\}`\}[^>]*>\{form\.partnerLabel\} <span[^>]*>\(\{t\('newsletterSignup\.optional'\)\}\)<\/span><\/label>/, 'the wording is the payload\'s, as plain text');
    });

    test(`newsletter_signup[${theme}]: token, stamp, page, locale and the sealed wording travel as hidden inputs`, () => {
        assert.match(markup(), /<input type="hidden" name="token" value=\{form\.token\} \/>/);
        assert.match(markup(), /<input type="hidden" name="stamp" value="" \/>/);
        assert.match(markup(), /<input type="hidden" name="page" value=\{Astro\.url\.pathname\} \/>/);
        assert.match(markup(), /<input type="hidden" name="locale" value=\{locale\} \/>/);
        assert.match(markup(), /<input type="hidden" name="wording" value=\{form\.wording\} \/>/);
    });

    test(`newsletter_signup[${theme}]: the honeypot is hidden from people and from assistive technology`, () => {
        const row = /<(\w+) data-signup-alt aria-hidden="true">([\s\S]*?)<\/\1>/.exec(markup());

        assert.ok(row);
        assert.match(row[2], /name=\{form\.honeypot\}/, 'its name is the website\'s own, from the payload');
        assert.match(row[2], /tabindex="-1"/);
        assert.match(row[2], /autocomplete="off"/);
        assert.match(row[2], /data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"/);
        assert.doesNotMatch(row[2], /type="hidden"|required/);
        assert.match(markup(), /<style is:inline set:html=\{NEWSLETTER_SIGNUP_STYLE\}>/);
    });

    test(`newsletter_signup[${theme}]: both outcomes have a line, hidden until the script shows one`, () => {
        const pending = /<p data-signup-status=\{NEWSLETTER_STATUS_PENDING\} role="status" tabindex="-1" hidden[^>]*>\{t\('newsletterSignup\.pending'\)\}<\/p>/.exec(markup());
        const error = /<p data-signup-status=\{NEWSLETTER_STATUS_ERROR\} role="alert" tabindex="-1" hidden[^>]*>\{t\('newsletterSignup\.error'\)\}<\/p>/.exec(markup());

        assert.ok(pending && error);
        assert.ok(pending.index < markup().indexOf('<form ') && error.index < markup().indexOf('<form '));
        assert.equal(NEWSLETTER_STATUS_PENDING, 'pending');
        assert.equal(NEWSLETTER_STATUS_ERROR, 'error');
    });

    test(`newsletter_signup[${theme}]: what is agreed to is the API's, the chrome is the dictionaries'`, () => {
        assert.match(markup(), /<Markdown text=\{form\.intro\}/);
        assert.match(markup(), /<Markdown text=\{form\.legal\}/);
        assert.ok(markup().indexOf('{form.legal}') > markup().indexOf('</form>'), 'the legal line closes the block');
        for (const key of ['emailLabel', 'required', 'optional', 'submit', 'leaveEmpty', 'pending', 'error']) {
            assert.match(markup(), new RegExp(`t\\('newsletterSignup\\.${key}'\\)`), key);
        }
        // No sentence is written in the component: every text node is an expression.
        const prose = markup().replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\{form(?:\.title| !== null) && \(/g, ' ').replace(/\{[^{}]*\}/g, ' ');
        assert.doesNotMatch(prose, /[A-Za-zÀ-ÿ]{4,}/, 'no hand-written word');
        assert.doesNotMatch(src(), /mailto:|—/);
        assert.doesNotMatch(src(), EMAIL);
        assert.deepEqual(markup().match(/<script[^>]*>/g), ['<script is:inline set:html={NEWSLETTER_SIGNUP_SCRIPT}>']);
        assert.doesNotMatch(markup(), /<img|<iframe|https?:/, 'nothing is loaded from elsewhere');
    });

    test(`newsletter_signup[${theme}]: registered in the theme's Block map`, () => {
        const blockMap = themeFile(theme, 'components/Block.astro');

        assert.match(blockMap, /import NewsletterSignup from '\.\.\/blocks\/NewsletterSignup\.astro';/);
        assert.match(blockMap, /newsletter_signup: NewsletterSignup,/);
    });
}

test('wiring: the middleware and the worker routes answer the newsletter paths', () => {
    const middleware = readFileSync(new URL('../src/middleware.ts', import.meta.url), 'utf-8');
    // The edge deployment's routing table and its worker (no Astro config involved).
    const edgeConfig = readFileSync(new URL('../src/lib/edge-config.ts', import.meta.url), 'utf-8');
    const worker = readFileSync(new URL('../src/edge/worker.ts', import.meta.url), 'utf-8');
    const types = readFileSync(new URL('../src/lib/foundry.ts', import.meta.url), 'utf-8');

    assert.match(middleware, /matchNewsletterPath\(context\.url\.pathname\)/);
    assert.ok(middleware.indexOf('matchNewsletterPath(context.url.pathname)') < middleware.indexOf('Resolve which tenant'), 'dispatched before tenant resolution');
    assert.match(edgeConfig, /newsletterRouteIncludes\(\)/);
    assert.match(worker, /matchNewsletterPath\(url\.pathname\)/);
    assert.match(types, /\| 'newsletter_signup'/);
});
