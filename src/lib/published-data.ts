/**
 * The folder of a website's tree that belongs to the CMS, not to the
 * build: the link map and the search map (`_data/links.json`,
 * `_data/search-map.json`) are published per website by Foundry,
 * placed in the tree or pushed to the bucket by the deployer.
 *
 * `public/_data/` exists for `astro dev` only: the export commands of
 * the CMS drop ONE website's maps there (`--to-public`, git-ignored)
 * so the dev server answers clicks. Astro copies `public/` into every
 * build, so without this step the build of website B carries the maps
 * of whichever website was exported last, and a deployment would
 * resolve B's clicks with A's map. A public build therefore leaves no
 * such folder: what a deployment serves there comes from the CMS for
 * that very website, or is absent.
 */
import fs from 'node:fs';
import path from 'node:path';

export const PUBLISHED_DATA_DIR = '_data';

/** Removes the folder from a built tree; true when there was one. */
export function dropPublishedData(clientDir: string): boolean {
    const folder = path.join(clientDir, PUBLISHED_DATA_DIR);
    if (!fs.existsSync(folder)) {
        return false;
    }
    fs.rmSync(folder, { recursive: true, force: true });

    return true;
}
