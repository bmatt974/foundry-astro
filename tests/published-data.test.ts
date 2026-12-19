/**
 * A public build leaves no `_data/` folder in its tree
 * (lib/published-data.ts): the maps there are published by the CMS for
 * each website, and what `public/_data/` holds for the dev server is
 * one website's, copied by Astro into the build of every other.
 *
 * Run: `npm test`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { dropPublishedData, PUBLISHED_DATA_DIR } from '../src/lib/published-data.ts';

let clientDir: string;

beforeEach(() => {
    clientDir = fs.mkdtempSync(path.join(os.tmpdir(), 'published-data-'));
    fs.writeFileSync(path.join(clientDir, 'index.html'), '<html></html>');
});

afterEach(() => {
    fs.rmSync(clientDir, { recursive: true, force: true });
});

test('the maps another website left in public/ are removed from the built tree', () => {
    fs.mkdirSync(path.join(clientDir, '_data', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(clientDir, '_data', 'search-map.json'), '{"site":{"slug":"another-website","id":1}}');
    fs.writeFileSync(path.join(clientDir, '_data', 'links.json'), '{"site":{"slug":"another-website","id":1}}');
    fs.writeFileSync(path.join(clientDir, '_data', 'deep', 'x.json'), '{}');

    assert.equal(dropPublishedData(clientDir), true);

    assert.equal(fs.existsSync(path.join(clientDir, '_data')), false);
    assert.deepEqual(fs.readdirSync(clientDir), ['index.html'], 'nothing else is touched');
});

test('a tree without the folder is left as it is', () => {
    assert.equal(dropPublishedData(clientDir), false);
    assert.deepEqual(fs.readdirSync(clientDir), ['index.html']);
});

test('only the top-level folder is the CMS\'s: a page path that happens to hold the name stays', () => {
    fs.mkdirSync(path.join(clientDir, 'fr', '_data'), { recursive: true });
    fs.writeFileSync(path.join(clientDir, 'fr', '_data', 'index.html'), '<html></html>');

    assert.equal(dropPublishedData(clientDir), false);
    assert.equal(fs.existsSync(path.join(clientDir, 'fr', '_data', 'index.html')), true);
});

test('the step runs first in the post-build chain, for public builds only', () => {
    const chain = fs.readFileSync(new URL('../scripts/build-site.mjs', import.meta.url), 'utf-8');
    const steps = [...chain.matchAll(/'scripts\/([a-z-]+\.ts)'/g)].map((match) => match[1]);
    assert.equal(steps[0], 'drop-published-data.ts', 'before the guards and before the edge record');
    assert.ok(steps.indexOf('drop-published-data.ts') < steps.indexOf('write-edge-config.ts'));

    const step = fs.readFileSync(new URL('../scripts/drop-published-data.ts', import.meta.url), 'utf-8');
    assert.match(step, /FOUNDRY_PREVIEW_TOKEN/, 'a preview build is served like the dev server and keeps its maps');
    assert.equal(PUBLISHED_DATA_DIR, '_data');
});
