/**
 * The file record of a built tree (lib/tree-record.ts). The deployer
 * computes the same record in PHP (`BuiltTreeRecord`), and a
 * disagreement refuses every deployment of the website: both sides
 * build the SAME fixture tree and assert the SAME literal digest.
 * Change one, change the other (`BuiltTreeRecordTest`).
 *
 * Run: `npm test`.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { treeFiles, treeRecord } from '../src/lib/tree-record.ts';

/** Shared with BuiltTreeRecordTest::FIXTURE_DIGEST. */
const FIXTURE_COUNT = 14;
const FIXTURE_DIGEST = '137befe1711a03d3176087b4a9245a73e13f996f7b333d89a15221c8f6b9b048';

/** The files of the fixture, in no particular order. Names are written as given, never normalised. */
const FIXTURE_FILES = [
    'index.html',
    '.htaccess',
    '.well-known/security.txt',
    'caf\u00e9/index.html', // precomposed (NFC)
    'cafe\u0301-decomposed.html', // combining accent (NFD)
    '\u6771\u4eac/index.html', // CJK
    'emoji-\u{1F39F}.html', // beyond the basic plane
    'z-\uff5e.txt', // sorts AFTER the next one by UTF-16 unit, BEFORE it by byte
    'z-\u{1F600}.txt',
    'back\\slash.html', // a backslash is a character of the name
    'fr/_data/kept.json', // a deeper folder of the placed name is counted
    '_database/x.json', // a name that only starts like the placed folder
    '_data/links.json', // the placed folder itself: left out
    '_data/deep/search-map.json',
];

let tree: string;

beforeEach(() => {
    tree = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-record-'));
    for (const file of FIXTURE_FILES) {
        fs.mkdirSync(path.join(tree, path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(tree, file), 'x');
    }
    fs.symlinkSync('index.html', path.join(tree, 'link-to-file.html')); // listed under the link's name
    fs.symlinkSync('fr', path.join(tree, 'link-to-directory')); // entered, like wrangler does
    fs.symlinkSync('nowhere', path.join(tree, 'broken-link')); // not listed
    fs.symlinkSync('..', path.join(tree, 'fr', 'loop')); // leads back to a directory being walked: not entered
    fs.mkdirSync(path.join(tree, 'empty-directory'));
});

afterEach(() => {
    fs.rmSync(tree, { recursive: true, force: true });
});

test('the fixture tree has the digest the PHP deployer asserts too', () => {
    assert.deepEqual(treeRecord(tree, '_data'), { count: FIXTURE_COUNT, digest: FIXTURE_DIGEST });
});

test('the canonical list: byte order, raw names, links followed as wrangler follows them, loops and broken links left out', () => {
    const files = treeFiles(tree, '_data').map((file) => file.toString('utf-8'));

    assert.deepEqual(files, [
        '.htaccess',
        '.well-known/security.txt',
        '_database/x.json',
        'back\\slash.html',
        'cafe\u0301-decomposed.html',
        'caf\u00e9/index.html',
        'emoji-\u{1F39F}.html',
        'fr/_data/kept.json',
        'index.html',
        'link-to-directory/_data/kept.json',
        'link-to-file.html',
        'z-\uff5e.txt',
        'z-\u{1F600}.txt',
        '\u6771\u4eac/index.html',
    ]);
    // What a plain JS sort would have given for the two names that tell the orders apart.
    assert.deepEqual(['z-\uff5e.txt', 'z-\u{1F600}.txt'].sort(), ['z-\u{1F600}.txt', 'z-\uff5e.txt']);
});

test('the digest is the SHA-256 of the sorted paths joined by a line feed', () => {
    const joined = Buffer.concat(treeFiles(tree, '_data').flatMap((file, index) => (index === 0 ? [file] : [Buffer.from('\n'), file])));

    assert.equal(treeRecord(tree, '_data').digest, createHash('sha256').update(joined).digest('hex'));
});

test('a later map push changes nothing, a lost page changes the record', () => {
    const before = treeRecord(tree, '_data');

    fs.writeFileSync(path.join(tree, '_data', 'another.json'), '{}');
    fs.rmSync(path.join(tree, '_data', 'links.json'));
    assert.deepEqual(treeRecord(tree, '_data'), before);

    fs.rmSync(path.join(tree, 'caf\u00e9', 'index.html'));
    assert.equal(treeRecord(tree, '_data').count, before.count - 1);
    assert.notEqual(treeRecord(tree, '_data').digest, before.digest);
});

test('a tree path given with a trailing slash is the same tree', () => {
    assert.deepEqual(treeRecord(`${tree}/`, '_data'), treeRecord(tree, '_data'));
});
