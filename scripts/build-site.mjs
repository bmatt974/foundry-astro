#!/usr/bin/env node
/**
 * Thin wrapper around `astro build` that maps positional + flag args
 * onto the WEBSITE_BUILD_* env vars `getStaticPaths` reads in
 * src/pages/[locale]/{index,[...path]}.astro.
 *
 * Usage:
 *   npm run build:site <hostname>
 *   npm run build:site <hostname> --locales fr,en
 *   npm run build:site <hostname> --paths fr/colisee,fr/
 *   npm run build:site <hostname> --locales fr --paths fr/colisee
 *
 * `<hostname>` matches a seeded WebsiteLocale.hostname row on the
 * Foundry backend (e.g. `site-a.foundry-astro.test`).
 *
 * The theme of the website is pinned by `astro.config.mjs`
 * (`pinTheme`), so the build holds that theme only.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { childExitCode } from './child-exit.mjs';

const args = process.argv.slice(2);
const positional = [];
const flags = {};

for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--locales' || a === '--paths') {
        const value = args[i + 1];
        if (value === undefined || value.startsWith('--')) {
            console.error(`Flag ${a} requires a value.`);
            process.exit(1);
        }
        flags[a.slice(2)] = value;
        i++;
    } else if (a === '-h' || a === '--help') {
        console.log('Usage: npm run build:site <hostname> [--locales fr,en] [--paths fr/colisee,fr/]');
        process.exit(0);
    } else if (a.startsWith('--')) {
        console.error(`Unknown flag: ${a}`);
        process.exit(1);
    } else {
        positional.push(a);
    }
}

const hostname = positional[0];
if (!hostname) {
    console.error('Usage: npm run build:site <hostname> [--locales fr,en] [--paths fr/colisee,fr/]');
    process.exit(1);
}

try {
    loadEnvFile('.env');
} catch {
    // No .env file — host env vars take over.
}

/** @type {Record<string, string | undefined>} */
const env = {
    ...process.env,
    WEBSITE_BUILD_HOSTNAME: hostname,
};
if (flags.locales) env.WEBSITE_BUILD_LOCALES = flags.locales;
if (flags.paths) env.WEBSITE_BUILD_PATHS = flags.paths;

console.log(
    `→ astro build for ${hostname}`
    + `${flags.locales ? ` (locales: ${flags.locales})` : ''}`
    + `${flags.paths ? ` (paths: ${flags.paths})` : ''}`,
);

// The records the build leaves for the head guard (what each page's
// payload carried, which routes were asked for): never start from a
// stale one.
rmSync(`dist/${hostname}/head-payload.jsonl`, { force: true });
rmSync(`dist/${hostname}/build-routes.json`, { force: true });
rmSync(`dist/${hostname}/build-scope.json`, { force: true });
rmSync(`dist/${hostname}/build-template.json`, { force: true });
// Same for the edge deployment record: a build that fails must not
// leave the previous one saying its tree is deployable.
rmSync(`dist/${hostname}/edge`, { recursive: true, force: true });

const child = spawn('astro', ['build'], { stdio: 'inherit', env });
child.on('exit', (code) => {
    if (code !== 0) {
        process.exit(childExitCode(code));
    }
    // Post-build chain runs sequentially. Each step exits non-zero
    // on failure and short-circuits the chain.
    runPostBuild([
        // 0. The maps under `_data/` are published by the CMS for each
        //    website, never build output: what Astro copied there from
        //    `public/` (a dev convenience holding ONE website's maps)
        //    is removed before anything reads or ships the tree.
        'scripts/drop-published-data.ts',
        // 1. Per-theme CSS path mimicry + fake responses.
        'scripts/mimic-cms-assets.ts',
        // 2. PurgeCSS — drops selectors no rendered HTML uses, on
        //    top of Tailwind's codebase-level purge.
        'scripts/purge-css.ts',
        // 3. Anti-footprint "human imperfection" injection — stale
        //    HTML comments + occasional missing loading=lazy. Runs
        //    last so its mutations land in the final dist.
        'scripts/inject-imperfections.ts',
        // 4. Head guard — reads the final HTML back and refuses the
        //    build when a page lacks its Open Graph tags, the
        //    max-image-preview directive, the feed or favicon link,
        //    or carries a search-console verification tag.
        'scripts/check-head.ts',
        // 5. Form guard — refuses a tree whose forms post where nothing
        //    answers, or that serves the script of another theme.
        'scripts/check-forms.ts',
        // 6. Edge deployment record — the worker's configuration and
        //    whether this tree is the whole website. Written last: a
        //    build refused above leaves none, and a tree without one
        //    is not deployable.
        'scripts/write-edge-config.ts',
    ], env);
});

function runPostBuild(scripts, env) {
    if (scripts.length === 0) {
        process.exit(0);
    }
    const [next, ...rest] = scripts;
    const child = spawn(
        'node',
        ['--experimental-strip-types', '--no-warnings=ExperimentalWarning', next],
        { stdio: 'inherit', env },
    );
    child.on('exit', (code) => {
        if (code !== 0) {
            process.exit(childExitCode(code));
        }
        runPostBuild(rest, env);
    });
}
