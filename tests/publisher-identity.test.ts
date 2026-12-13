/**
 * The identity block of a legal notice, in its three publisher modes
 * (2026-12-13). The API composes it as a key-facts payload; the themes
 * only print it. In `owner_image` mode the owner's details exist in
 * the payload as pixels alone, and nothing on the front may put them
 * back as text: no alt, no title, no caption, no label.
 *
 * Structural like `theme-meta-search.test.ts`: the repo has no Astro
 * render harness, so the parser is exercised for real and each theme's
 * `KeyFacts.astro` is read off disk. Every detail below is made up.
 *
 * Run: `npm test`.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

import { parseKeyFacts } from '../src/lib/blocks/key-facts.ts';

const THEMES = ['basic', 'wp-classic', 'drupal-bartik', 'bootstrap-classic'] as const;

const SITE_FACTS = [
    { label: 'Website', value: 'Rome Billets' },
    { label: 'Web address', value: 'rome-billets.example' },
    { label: 'Contact', value: 'contact@rome-billets.example' },
    { label: 'Hosting', value: 'Example Hosting Ltd (example.invalid)' },
];

const OWNER = ['Jane Placeholder', '1 Example Street, 00000 Testville', '+00 0 00 00 00 00'];

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function block(content: Record<string, unknown>) {
    return { block_type: 'key_facts', settings: { source: 'publisher_identity' }, content } as never;
}

test('site_only: the website details, no image', () => {
    const parsed = parseKeyFacts(block({ title: 'Site details', facts: SITE_FACTS }));

    assert.deepEqual(parsed.facts, SITE_FACTS);
    assert.equal(parsed.image, undefined);
});

test('owner_text: the owner details are printed as ordinary facts', () => {
    const facts = [...SITE_FACTS, { label: 'Publisher', value: OWNER[0] }, { label: 'Postal address', value: OWNER[1] }];
    const parsed = parseKeyFacts(block({ title: 'Site details', facts }));

    assert.deepEqual(parsed.facts.map((fact) => fact.value).slice(-2), [OWNER[0], OWNER[1]]);
    assert.equal(parsed.image, undefined);
});

test('owner_image: what the theme prints holds none of the owner details as text', () => {
    const parsed = parseKeyFacts(block({
        title: 'Site details',
        facts: SITE_FACTS,
        image: { src: PNG, width: 560, height: 178 },
    }));

    assert.deepEqual(parsed.image, { src: PNG, width: 560, height: 178 });
    // Everything a theme can print from the parsed block, image bytes included.
    const printable = JSON.stringify(parsed);
    for (const detail of OWNER) {
        assert.ok(!printable.includes(detail), `"${detail}" must not reach the page as text`);
    }
    // The parsed image is three fields and nothing a theme could print as words.
    assert.deepEqual(Object.keys(parsed.image ?? {}).sort(), ['height', 'src', 'width']);
});

test('owner_image: an alt or caption sent with the image is dropped', () => {
    const parsed = parseKeyFacts(block({
        facts: SITE_FACTS,
        image: { src: PNG, width: 560, height: 178, alt: OWNER[0], caption: OWNER[1] },
    }));

    assert.ok(!JSON.stringify(parsed).includes(OWNER[0]));
    assert.ok(!JSON.stringify(parsed).includes(OWNER[1]));
});

test('owner_image: an image at an address is refused, it could be crawled and indexed', () => {
    for (const src of ['https://rome-billets.example/owner.png', '/owner.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,']) {
        const parsed = parseKeyFacts(block({ facts: SITE_FACTS, image: { src, width: 560, height: 178 } }));
        assert.equal(parsed.image, undefined, src);
    }
});

test('owner_image: an image without real dimensions is refused', () => {
    for (const image of [{ src: PNG }, { src: PNG, width: 0, height: 10 }, { src: PNG, width: '560', height: 178 }]) {
        assert.equal(parseKeyFacts(block({ facts: SITE_FACTS, image })).image, undefined);
    }
});

for (const theme of THEMES) {
    const source = readFileSync(new URL(`../src/themes/${theme}/blocks/KeyFacts.astro`, import.meta.url), 'utf-8');
    const images = source.match(/<img\s[^>]*>/g) ?? [];

    test(`identity[${theme}]: the image is printed from the parsed block, once`, () => {
        assert.equal(images.length, 1, 'exactly one <img>');
        assert.match(images[0], /src=\{image\.src\}/);
        assert.match(images[0], /width=\{image\.width\}/);
        assert.match(images[0], /height=\{image\.height\}/);
        assert.match(source, /\{image && \(/, 'printed only when the API sent one');
    });

    test(`identity[${theme}]: no alternative text, title or caption repeats the details`, () => {
        assert.match(images[0], /alt=""/, 'empty alt');
        assert.ok(!/\b(title|aria-label|aria-describedby|longdesc)=/.test(images[0]), 'no textual twin on the image');
        assert.ok(!/<figcaption/.test(source), 'no caption');
    });

    test(`identity[${theme}]: the image sits outside search snippets`, () => {
        assert.match(source, /data-nosnippet>\s*<img/, 'wrapped in a data-nosnippet element');
    });

    test(`identity[${theme}]: a block that is only an image still renders`, () => {
        assert.match(source, /hasContent = [^;]*image !== undefined/);
    });
}
