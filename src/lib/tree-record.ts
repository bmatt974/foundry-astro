/**
 * The file record of a built tree: how many files it holds and a
 * digest of their names. The build writes it in the edge snapshot
 * (`scripts/write-edge-config.ts`); the deployer computes it again on
 * the kept tree before shipping it
 * (`App\Services\Websites\Regeneration\Deployers\BuiltTreeRecord`). A
 * disagreement between the two is a refusal of every deployment of
 * the website, so both follow ONE canonical form, held by a shared
 * fixture on each side (`tests/tree-record.test.ts`,
 * `BuiltTreeRecordTest`):
 *
 *   - a file is listed when it is what `wrangler` uploads. wrangler
 *     lists with a recursive `readdir` and reads with `stat`, and both
 *     follow symbolic links (checked with those two calls under Node
 *     22.24): a link to a regular file is listed under the link's
 *     name, a link to a directory is ENTERED and its files listed
 *     under the link's name. A broken link is not listed (wrangler
 *     itself stops on one), and a directory link that leads back to a
 *     directory being walked is not entered, so the walk ends;
 *   - a path is relative to the tree, its segments joined by `/`, each
 *     segment being the bytes the filesystem gave: no separator is
 *     rewritten (a backslash is a character of a name on POSIX), no
 *     Unicode form is normalised;
 *   - the top-level folder the deployer writes into itself is left out
 *     (a folder of the same name deeper in the tree is not);
 *   - the paths are sorted by BYTE order (not by UTF-16 code unit,
 *     which differs beyond the basic plane), joined by a line feed,
 *     and hashed with SHA-256.
 *
 * POSIX only, like the machines that build: names are read as bytes.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';

export interface TreeRecord {
    count: number;
    digest: string;
}

const SLASH = Buffer.from('/');
const LINE_FEED = Buffer.from('\n');

function filesOf(root: Buffer, relativeDirectory: Buffer | null, excludedTopFolder: Buffer, walking: string[]): Buffer[] {
    const directory = relativeDirectory === null ? root : Buffer.concat([root, SLASH, relativeDirectory]);
    // The real directories on the way down: a link back to one of them is a loop.
    const here = [...walking, fs.realpathSync(directory)];
    const files: Buffer[] = [];

    for (const entry of fs.readdirSync(directory, { encoding: 'buffer', withFileTypes: true })) {
        const name = entry.name as unknown as Buffer;
        if (relativeDirectory === null && name.equals(excludedTopFolder)) {
            continue;
        }

        const relative = relativeDirectory === null ? name : Buffer.concat([relativeDirectory, SLASH, name]);
        const full = Buffer.concat([root, SLASH, relative]);
        // `statSync` follows a link, like wrangler's own `stat`.
        const target = entry.isSymbolicLink() ? fs.statSync(full, { throwIfNoEntry: false }) : entry;
        if (target === undefined) {
            continue;
        }

        if (target.isDirectory()) {
            if (!entry.isSymbolicLink() || !here.includes(fs.realpathSync(full))) {
                files.push(...filesOf(root, relative, excludedTopFolder, here));
            }
        } else if (target.isFile()) {
            files.push(relative);
        }
    }

    return files;
}

/** The canonical, sorted list of the tree's files, as bytes. */
export function treeFiles(tree: string, excludedTopFolder: string): Buffer[] {
    return filesOf(Buffer.from(tree.replace(/\/+$/, '')), null, Buffer.from(excludedTopFolder), []).sort(Buffer.compare);
}

export function treeRecord(tree: string, excludedTopFolder: string): TreeRecord {
    const files = treeFiles(tree, excludedTopFolder);
    const hash = createHash('sha256');
    files.forEach((file, index) => {
        if (index > 0) {
            hash.update(LINE_FEED);
        }
        hash.update(file);
    });

    return { count: files.length, digest: hash.digest('hex') };
}
