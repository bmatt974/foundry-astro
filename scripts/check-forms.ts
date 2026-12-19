#!/usr/bin/env node --experimental-strip-types
/**
 * Build guard on the forms (`src/lib/forms/tree-guard.ts`): refuses a
 * tree whose forms post where nothing answers, or that serves the
 * script of another theme. Step of the post-build chain, before the
 * edge record: a tree refused here has none and is not deployable.
 *
 * On a tree kept from an earlier build:
 *
 *   npm run check:forms -- dist/<hostname>/client
 */
import fs from 'node:fs';
import path from 'node:path';
import { readBuildTemplate } from '../src/lib/build-routes.ts';
import { formTreeFailures } from '../src/lib/forms/tree-guard.ts';

try {
    process.loadEnvFile('.env');
} catch {
    // No .env file: host env vars take over.
}

const explicit = process.argv[2];
const hostname = process.env.WEBSITE_BUILD_HOSTNAME;
if (!explicit && !hostname) {
    console.log('[check-forms] No WEBSITE_BUILD_HOSTNAME and no directory given, skipping.');
    process.exit(0);
}
if (!explicit && (process.env.FOUNDRY_PREVIEW_TOKEN ?? '').trim() !== '') {
    console.log('[check-forms] Preview build (pages rendered on request): no tree to check, skipping.');
    process.exit(0);
}

const root = explicit ?? path.join('dist', hostname as string, 'client');
if (!fs.existsSync(root)) {
    console.error(`[check-forms] ${root} does not exist: nothing was built to check.`);
    process.exit(1);
}

const built = readBuildTemplate(path.dirname(path.resolve(root)));
const failures = built === null
    ? ['the build did not record its theme: it predates the forms of today, build the website again']
    : formTreeFailures(root, built.template, path.join(import.meta.dirname, '..', 'src', 'themes'));

if (failures.length > 0) {
    console.error(`[check-forms] BUILD REFUSED for ${root}\n${failures.map((failure) => `  - ${failure}`).join('\n')}`);
    process.exit(1);
}
console.log(`[check-forms] ${root}: every form posts where it is answered.`);
