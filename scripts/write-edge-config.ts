#!/usr/bin/env node --experimental-strip-types
/**
 * Last step of the post-build chain in `build-site.mjs`: leaves, next
 * to the static tree, what an edge deployment of this hostname needs
 * (`src/lib/edge-config.ts`): the worker's configuration and the
 * record saying whether the tree is the whole website.
 *
 * It runs after the head guard on purpose: a build the guard refused
 * leaves no record, and a tree without a record is not deployable.
 *
 * A build carrying a preview token renders its pages on request and
 * has no static tree to deploy: nothing is written.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    EDGE_CONFIG_FILE,
    EDGE_DIR,
    EDGE_SNAPSHOT_FILE,
    edgeSnapshot,
    EDGE_PLACED_DIR,
    edgeWorkerConfig,
    formActionsIn,
} from '../src/lib/edge-config.ts';
import { readBuildScope, readBuildTemplate } from '../src/lib/build-routes.ts';
import { treeRecord } from '../src/lib/tree-record.ts';

try {
    process.loadEnvFile('.env');
} catch {
    // No .env file: host env vars take over.
}

const hostname = process.env.WEBSITE_BUILD_HOSTNAME;
if (!hostname) {
    console.log('[write-edge-config] No WEBSITE_BUILD_HOSTNAME, skipping.');
    process.exit(0);
}
if ((process.env.FOUNDRY_PREVIEW_TOKEN ?? '').trim() !== '') {
    console.log('[write-edge-config] Preview build (pages rendered on request): nothing to deploy, skipping.');
    process.exit(0);
}

const buildRoot = path.join('dist', hostname);
const clientDir = path.join(buildRoot, 'client');
if (!fs.existsSync(clientDir)) {
    console.error(`[write-edge-config] ${clientDir} does not exist: nothing was built.`);
    process.exit(1);
}

// The worker reads the forms of these pages as the theme that printed
// them: without the build's own record it could only guess.
const built = readBuildTemplate(buildRoot);
if (built === null) {
    console.error(`[write-edge-config] ${buildRoot} does not say which theme its pages were built with.`);
    process.exit(1);
}

const formPages = fs.readdirSync(clientDir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.html'))
    .flatMap((file) => formActionsIn(fs.readFileSync(path.join(clientDir, file), 'utf-8')));

const edgeDir = path.join(buildRoot, EDGE_DIR);

let config: Record<string, unknown>;
try {
    config = edgeWorkerConfig({
        hostname,
        main: path.relative(edgeDir, path.join('src', 'edge', 'worker.ts')),
        assetsDirectory: path.relative(edgeDir, clientDir),
        template: built.template,
        formPages,
    });
} catch (error) {
    console.error(`[write-edge-config] NOT DEPLOYABLE at the edge: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
fs.mkdirSync(edgeDir, { recursive: true });
fs.writeFileSync(path.join(edgeDir, EDGE_CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);

// Completeness comes from what the build recorded when it listed its
// pages, never from a second reading of the environment: a filter
// that reached the build through a mode file is in that record too.
const snapshot = edgeSnapshot(hostname, readBuildScope(buildRoot), treeRecord(clientDir, EDGE_PLACED_DIR));
fs.writeFileSync(path.join(edgeDir, EDGE_SNAPSHOT_FILE), `${JSON.stringify(snapshot, null, 2)}\n`);

console.log(`[write-edge-config] ${edgeDir}: ${snapshot.complete ? 'complete tree' : `PARTIAL tree (${snapshot.filters.join(', ')}), not deployable as a snapshot`}.`);
