/**
 * Newsletter sign-up block: the parser, the dictionaries and where the
 * block is wired. What each theme prints, and what its script and the
 * server do with it, is `theme-forms.test.ts`, on the rendered HTML.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { parseNewsletterSignup } from '../src/lib/blocks/newsletter-signup.ts';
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
    assert.equal(form.token, PAYLOAD.token);
    assert.equal(form.wording, PAYLOAD.wording);
    assert.deepEqual(form.limits, { email: 254 });
    assert.equal(form.uid, '7');
    assert.notEqual(parseNewsletterSignup(block(PAYLOAD, 8))!.uid, form.uid, 'two blocks on one page do not share their ids');
});

test('parser: a sign-up that could not be sent, or whose consent could not be proven, is not printed', () => {
    assert.equal(parseNewsletterSignup(block({ ...PAYLOAD, token: '' })), null, 'no token: the API has no signing secret');
    for (const missing of ['wording', 'intro', 'partner_label', 'legal']) {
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
});

test('dictionaries: every language labels the controls and the outcomes, and writes no consent', () => {
    const keys = ['required', 'optional', 'confirmPrompt', 'confirmButton', 'unsubscribePrompt', 'unsubscribeButton', 'partnerWithdrawPrompt', 'partnerWithdrawButton', 'partnersIncluded', 'partnersNotIncluded', 'partnerWithdrawLink', 'confirmed', 'unsubscribed', 'partnerWithdrawn', 'invalidLink', 'back'];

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
            for (const theme of THEMES) {
                assert.notEqual(dictionary.themeForms[theme].newsletter.sent, en.themeForms[theme].newsletter.sent, `${locale} ${theme} is translated`);
            }
        }
    }
});

for (const theme of THEMES) {
    test(`newsletter_signup[${theme}]: registered in the theme's Block map`, () => {
        const blockMap = themeFile(theme, 'components/Block.astro');

        assert.match(blockMap, /import NewsletterSignup from '\.\.\/blocks\/NewsletterSignup\.astro';/);
        assert.match(blockMap, /newsletter_signup: NewsletterSignup,/);
    });
}

test('wiring: the block type is known, and the links of the mails reach an edge deployment\'s worker', () => {
    assert.match(readFileSync(new URL('../src/lib/foundry.ts', import.meta.url), 'utf-8'), /\| 'newsletter_signup'/);
    assert.match(readFileSync(new URL('../src/lib/edge-config.ts', import.meta.url), 'utf-8'), /newsletterRouteIncludes\(\)/);
});
