#!/usr/bin/env node --experimental-strip-types
/**
 * First step of the post-build chain in `build-site.mjs`: a public
 * build leaves no `_data/` folder in its tree (see
 * `src/lib/published-data.ts`). The maps are published by the CMS for
 * each website; whatever `public/_data/` held for the dev server is
 * another website's as often as not, and is never build output.
 *
 * A build carrying a preview token is served by its own Node server
 * like the dev server is, maps included: it is left alone.
 */
import path from 'node:path';
import { dropPublishedData, PUBLISHED_DATA_DIR } from '../src/lib/published-data.ts';

try {
    process.loadEnvFile('.env');
} catch {
    // No .env file: host env vars take over.
}

const hostname = process.env.WEBSITE_BUILD_HOSTNAME;
if (!hostname) {
    console.log('[drop-published-data] No WEBSITE_BUILD_HOSTNAME, skipping.');
    process.exit(0);
}
if ((process.env.FOUNDRY_PREVIEW_TOKEN ?? '').trim() !== '') {
    console.log('[drop-published-data] Preview build: served like the dev server, left as it is.');
    process.exit(0);
}

const clientDir = path.join('dist', hostname, 'client');
console.log(dropPublishedData(clientDir)
    ? `[drop-published-data] Removed ${clientDir}/${PUBLISHED_DATA_DIR} (copied from public/, not this website's to ship).`
    : `[drop-published-data] ${clientDir} holds no ${PUBLISHED_DATA_DIR}/.`);
