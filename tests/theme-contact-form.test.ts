/**
 * Contact form block: the parser, the dictionaries and where the block
 * is wired. What each theme prints, and what its script and the server
 * do with it, is `theme-forms.test.ts`, on the rendered HTML.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { CONTACT_SUBJECTS, parseContactForm } from '../src/lib/blocks/contact-form.ts';
import { parseKeyFacts } from '../src/lib/blocks/key-facts.ts';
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
    assert.equal(form.token, PAYLOAD.token);
    assert.deepEqual(form.subjects, ['general', 'report_content', 'my_data']);
    assert.deepEqual(form.limits, { name: 120, email: 254, message: 5000 });
});

test('parser: a form that could not be sent is not printed', () => {
    assert.equal(parseContactForm(block({ ...PAYLOAD, token: '' })), null, 'no token: the API has no signing secret');
    assert.equal(parseContactForm(block({ ...PAYLOAD, subjects: ['partnership'] })), null, 'no subject the dictionaries can label');
    assert.equal(parseContactForm(block({})), null);
});

test('parser: unknown subjects are dropped, missing limits fall back', () => {
    const form = parseContactForm(block({ ...PAYLOAD, title: undefined, subjects: ['my_data', 'partnership', 'general'], limits: { name: -1 } }));

    assert.ok(form);
    assert.equal(form.title, undefined);
    assert.deepEqual(form.subjects, ['general', 'my_data'], 'in the dictionaries order');
    assert.deepEqual(form.limits, { name: 120, email: 254, message: 5000 });
});

test('parser: where the form posts and its honeypot are the theme\'s, whatever the payload says', () => {
    const form = parseContactForm(block({ ...PAYLOAD, action: 'https://elsewhere.example/send', honeypot: 'x" onfocus="alert(1)' }));

    assert.ok(form);
    assert.doesNotMatch(JSON.stringify(form), /elsewhere|onfocus/);
});

test('dictionaries: every language labels every control and subject, with no address and no em dash', () => {
    for (const [locale, dictionary] of Object.entries({ en, fr, de, es, it, nl, pt })) {
        const leaves = (value: object): string[] => Object.values(value).flatMap((one) => (typeof one === 'string' ? [one] : leaves(one)));
        assert.deepEqual(Object.keys(dictionary.themeForms).sort(), [...THEMES].sort(), locale);
        for (const theme of ['basic', 'wp-classic', 'bootstrap-classic'] as const) {
            assert.deepEqual(Object.keys(dictionary.themeForms[theme].contact.subjects), [...CONTACT_SUBJECTS], `${locale} ${theme}`);
        }
        const strings = leaves({ ...dictionary.contactForm, ...dictionary.themeForms });
        assert.equal(strings.length, 69, locale);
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
    test(`contact_form[${theme}]: registered in the theme's Block map`, () => {
        const blockMap = themeFile(theme, 'components/Block.astro');

        assert.match(blockMap, /import ContactForm from '\.\.\/blocks\/ContactForm\.astro';/);
        assert.match(blockMap, /contact_form: ContactForm,/);
    });

    test(`key_facts[${theme}]: a linked fact renders as a link`, () => {
        assert.match(themeFile(theme, 'blocks/KeyFacts.astro'), /f\.href \? <a href=\{f\.href\}/);
    });
}

test('wiring: both runtimes hand every request to the one gateway, with the website\'s theme', () => {
    const middleware = readFileSync(new URL('../src/middleware.ts', import.meta.url), 'utf-8');
    const worker = readFileSync(new URL('../src/edge/worker.ts', import.meta.url), 'utf-8');

    assert.match(middleware, /handleFormRequest\(\{[^}]*template,/);
    assert.ok(middleware.indexOf('await handleFormRequest(') > middleware.indexOf('Resolve which tenant'), 'once the theme is known');
    assert.ok(middleware.indexOf('await handleFormRequest(') < middleware.indexOf('context.locals.tenant = {'), 'before a page is rendered');
    assert.match(worker, /handleFormRequest\(\{[^}]*template: process\.env\.WEBSITE_TEMPLATE/);
});
