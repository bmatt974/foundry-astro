/**
 * Runs the head guard over a built website: every file under the
 * static output is read back and held against the route list the CMS
 * gave the build, so the verdict is about the bytes a host will serve.
 *
 * On top of the per-page rules of `head-guard.ts`, a build adds what
 * only the whole directory can tell:
 *
 *   - coverage: every route the CMS listed has an output, that output
 *     is an HTML document (not a fragment, not an error text, not a
 *     redirect stub), and no HTML page exists that the CMS does not
 *     know. Without a route list the build is refused;
 *   - whether the website ships a feed (an RSS or Atom file anywhere
 *     in the output, per-locale ones included, or any page linking
 *     one), which makes the feed link due on every indexable page;
 *   - whether a favicon link, or an `og:image` on the website's own
 *     host, points at a file the build really wrote;
 *   - whether a search-console verification FILE sits in the output;
 *   - whether too many pages only warn (see `MAX_WARNING_SHARE`).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { indexBuildRoutes, routeKey, type BuildRoute } from './build-routes.ts';
import {
    absoluteHttpHost,
    baseHref,
    checkHead,
    faviconHrefs,
    feedHrefs,
    isRedirectStub,
    isVerificationFile,
    ogImages,
    parseHead,
    refusals,
    type HeadViolation,
    type ParsedHead,
} from './head-guard.ts';
import { normalisePagePath, type HeadPayload } from './head-payload.ts';

/**
 * A warning excuses a page the API left without a description or an
 * image. When more than this share of the indexable CONTENT pages
 * (route kind `page`) only warn, it is no longer a few empty payloads
 * but a template (or a record) that forgot on every page at once: the
 * build is refused.
 *
 * Locale landings and authors are left out of both sides of the
 * share: a landing always warns today (the API has no description nor
 * image for it) and so does an author without a photo, by decision.
 * Counting them would refuse a small website for what is known.
 */
export const MAX_WARNING_SHARE = 0.5;

/**
 * Below this many indexable content pages the share above is not
 * read: a surgical rebuild of one page would otherwise be refused as
 * soon as that page warns.
 */
export const MIN_PAGES_FOR_WARNING_SHARE = 4;

/** Name under which a failure of the build as a whole is listed. */
export const WHOLE_BUILD = '(build)';

export interface PageReport {
    /** Path relative to the build's static root, e.g. `fr/colisee/index.html`. */
    file: string;
    violations: HeadViolation[];
}

export interface BuildExpectations {
    /** The website is meant to have a favicon (`websiteHasFavicon()`). */
    hasFavicon: boolean;
    /**
     * The website's own hostnames, the build's first: for `og:url`,
     * local files, and routes (a route is one hostname AND one path;
     * the output tree is read as the build hostname's first).
     */
    hostnames: readonly string[];
    /**
     * The routes the CMS listed for this build (`readBuildRoutes()`).
     * Null or without a page: the build is refused.
     */
    routes: BuildRoute[] | null;
    /**
     * Page path → what its API payload carried (`readHeadPayloads()`).
     * A page absent from the map is judged as if it carried everything.
     */
    payloads?: Map<string, HeadPayload>;
}

export interface BuildReport {
    /** Indexable pages, checked against every rule. */
    indexableCount: number;
    /** Noindex pages (the 404 page included): favicon and robots only. */
    noindexCount: number;
    /** Redirect stubs, not checked beyond verification tags. */
    redirectCount: number;
    /** `.html` files that are neither a CMS route nor an HTML document. */
    nonDocuments: string[];
    hasFeed: boolean;
    /** Pages breaking at least one rule that refuses the build. */
    failures: PageReport[];
    /** Pages only reported: tags the API payload gave no value for. */
    warnings: PageReport[];
}

async function collectFiles(root: string): Promise<string[]> {
    const out: string[] = [];
    async function walk(dir: string): Promise<void> {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(full);
            } else {
                out.push(full);
            }
        }
    }
    await walk(root);
    return out.sort();
}

function isHtmlDocument(html: string): boolean {
    return /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html[\s>])/i.test(html);
}

/** An RSS or Atom document, told by its root element and not by its file name. */
function isFeedDocument(xml: string): boolean {
    const start = xml.slice(0, 2048).replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/gi, '').trimStart();
    return /^<rss[\s>]/i.test(start)
        || /^<rdf:RDF[\s>][^>]*purl\.org\/rss/i.test(start)
        || /^<feed[\s>][^>]*www\.w3\.org\/2005\/Atom/i.test(start);
}

async function exists(file: string): Promise<boolean> {
    try {
        return (await fs.stat(file)).isFile();
    } catch {
        return false;
    }
}

/** A reference whose percent-encoding no decoder accepts (`%E0%A4%A`). */
class MalformedReference extends Error {}

function refuse(rule: HeadViolation['rule'], message: string): HeadViolation {
    return { rule, message, severity: 'refuse' };
}

export async function checkBuildDirectory(root: string, expectations: BuildExpectations): Promise<BuildReport> {
    const report: BuildReport = {
        indexableCount: 0,
        noindexCount: 0,
        redirectCount: 0,
        nonDocuments: [],
        hasFeed: false,
        failures: [],
        warnings: [],
    };
    const ownHosts = expectations.hostnames.map((hostname) => hostname.toLowerCase());
    const routes = expectations.routes === null ? null : indexBuildRoutes(expectations.routes);
    const pageRoutes = [...(routes?.byKey.values() ?? [])]
        .filter((route) => route.kind !== 'redirect' && ownHosts.includes(route.hostname));
    /** The route at this path on the build hostname, else on another hostname of the website. */
    const routeAt = (pagePath: string): BuildRoute | undefined => ownHosts
        .map((hostname) => routes?.byKey.get(routeKey(hostname, pagePath)))
        .find((route) => route !== undefined);
    if (routes === null || pageRoutes.length === 0) {
        report.failures.push({
            file: WHOLE_BUILD,
            violations: [refuse('coverage', routes === null
                ? 'the build left no route list: nothing to hold the output against'
                : 'the CMS listed no page for this build')],
        });
        return report;
    }
    if (routes.conflicts.length > 0) {
        report.failures.push({
            file: WHOLE_BUILD,
            violations: routes.conflicts.map((address) => refuse('coverage', `the CMS lists ${address} twice and disagrees with itself on its kind or indexability`)),
        });
    }

    const files = await collectFiles(root);
    const relative = (file: string): string => path.relative(root, file).split(path.sep).join('/');
    /**
     * The file a reference names inside the build, or null when it
     * leaves the build (another origin, a data URI). A relative
     * reference resolves against the page's `<base href>` when it has
     * one, as a browser does. Throws a readable error on a reference
     * no URL decoder accepts.
     */
    const localTarget = (written: string, pageFile: string, base: string | null = null): string | null => {
        let reference = written;
        const isAbsolute = (value: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//');
        if (base !== null && !isAbsolute(reference)) {
            try {
                const pageUrl = `https://${ownHosts[0]}/${relative(pageFile)}`;
                reference = new URL(reference, new URL(base, pageUrl)).href;
            } catch {
                throw new MalformedReference(written);
            }
        }
        let pathname = reference;
        if (isAbsolute(reference)) {
            const absolute = reference.startsWith('//') ? `https:${reference}` : reference;
            const host = absoluteHttpHost(absolute);
            if (host === null || !ownHosts.includes(host)) {
                return null;
            }
            pathname = new URL(absolute).pathname;
        }
        try {
            pathname = decodeURIComponent(pathname.split(/[?#]/)[0]);
        } catch {
            throw new MalformedReference(reference);
        }
        return pathname.startsWith('/')
            ? path.join(root, pathname)
            : path.join(path.dirname(pageFile), pathname);
    };

    /** Whether the reference is a file of the build; a malformed one becomes a refusal. */
    const missingLocalFile = async (reference: string, pageFile: string, violations: HeadViolation[], rule: HeadViolation['rule'], base: string | null = null): Promise<boolean> => {
        try {
            const target = localTarget(reference, pageFile, base);
            return target !== null && !(await exists(target));
        } catch (err) {
            if (!(err instanceof MalformedReference)) {
                throw err;
            }
            violations.push(refuse(rule, `malformed percent-encoding in a URL of the page: ${reference}`));
            return false;
        }
    };

    const pages: {
        file: string;
        name: string;
        pagePath: string;
        html: string;
        parsed: ParsedHead;
        indexable: boolean;
        kind: BuildRoute['kind'] | 'not-found';
        host: string | undefined;
    }[] = [];
    const feedFiles: string[] = [];
    const written = new Set<string>();

    for (const file of files) {
        const name = relative(file);
        if (isVerificationFile(path.basename(file))) {
            report.failures.push({
                file: name,
                violations: [refuse('verification', 'search-console verification file in the build: verify through a DNS record')],
            });
            continue;
        }
        if (file.endsWith('.xml')) {
            if (isFeedDocument(await fs.readFile(file, 'utf-8'))) {
                feedFiles.push(name);
            }
            continue;
        }
        if (!file.endsWith('.html')) {
            continue;
        }

        const html = await fs.readFile(file, 'utf-8');
        const parsed = isHtmlDocument(html) ? parseHead(html) : null;
        const isDocument = parsed !== null;
        const pagePath = normalisePagePath(name);
        const route = name === '404.html' ? undefined : routeAt(pagePath);
        const host = route?.hostname ?? ownHosts[0];
        const isStub = parsed !== null && isRedirectStub(parsed, pagePath, host);
        written.add(pagePath);

        if (name !== '404.html' && (route === undefined || route.kind === 'redirect')) {
            // A stub is a redirect only where the CMS lists one: an
            // unknown file is refused, immediate refresh or not.
            if (isStub && route !== undefined) {
                report.redirectCount += 1;
                // A stub is still read for verification tags.
                const violations = refusals(checkHead(html, { indexable: false, hasFeed: false, hasFavicon: false, hostnames: ownHosts }));
                if (violations.length > 0) {
                    report.failures.push({ file: name, violations });
                }
            } else if (route !== undefined) {
                report.failures.push({ file: name, violations: [refuse('coverage', 'the CMS lists a redirect here but the output is not a redirect stub')] });
            } else if (isDocument) {
                report.failures.push({
                    file: name,
                    violations: [refuse('coverage', `an HTML page the CMS route list does not know${isStub ? ' (a redirect stub where the CMS lists no redirect)' : ''}`)],
                });
            } else {
                report.nonDocuments.push(name);
            }
            continue;
        }

        if (parsed === null) {
            report.failures.push({ file: name, violations: [refuse('coverage', 'the output of this route is not an HTML document (a fragment or an error text)')] });
            continue;
        }
        if (isStub) {
            report.failures.push({ file: name, violations: [refuse('coverage', 'the output of this route is a redirect stub, the CMS lists a page')] });
            continue;
        }
        pages.push({ file, name, pagePath, html, parsed, indexable: route?.indexable ?? false, kind: route?.kind ?? 'not-found', host });
    }

    for (const route of pageRoutes) {
        if (!written.has(route.path)) {
            report.failures.push({
                file: `${route.path.replace(/^\//, '')}${route.path === '/' ? '' : '/'}index.html`,
                violations: [refuse('coverage', `the CMS lists ${route.path} but the build wrote no page for it`)],
            });
        }
    }

    const linksFeed = pages.some((page) => feedHrefs(page.parsed).length > 0);
    report.hasFeed = feedFiles.length > 0 || linksFeed;
    if (feedFiles.length > 0 && !linksFeed) {
        report.failures.push({
            file: feedFiles[0],
            violations: [refuse('feed', `the build ships a feed (${feedFiles.join(', ')}) that no page links`)],
        });
    }
    /**
     * The feeds a page may link: those of the feed directory sitting
     * closest above it, so `fr/feed.xml` and `fr/atom.xml` for a page
     * under `fr/`, the root feeds elsewhere. Linking any ONE of them is
     * enough. Empty when no shipped feed covers the page.
     */
    const feeds = feedFiles.map((feed) => ({ feed, dir: path.posix.dirname(feed) }));
    const feedsFor = (pageName: string): string[] => {
        const covering = feeds.filter(({ dir }) => dir === '.' || pageName.startsWith(`${dir}/`));
        const nearest = covering.map(({ dir }) => dir).sort((x, y) => y.length - x.length)[0];
        return covering.filter(({ dir }) => dir === nearest).map(({ feed }) => feed);
    };

    let contentPages = 0;
    let contentPagesWarning = 0;

    for (const page of pages) {
        const { name, pagePath, parsed } = page;
        const violations = checkHead(page.html, {
            indexable: page.indexable,
            pagePath,
            pageHost: page.host,
            hasFeed: report.hasFeed,
            hasFavicon: expectations.hasFavicon,
            hostnames: ownHosts,
            payload: expectations.payloads?.get(pagePath),
        });
        const base = baseHref(parsed);
        for (const href of faviconHrefs(parsed)) {
            if (await missingLocalFile(href, page.file, violations, 'favicon', base)) {
                violations.push(refuse('favicon', `favicon link points at a file the build did not write: ${href}`));
            }
        }
        if (page.indexable) {
            for (const image of ogImages(parsed)) {
                if (await missingLocalFile(image, page.file, violations, 'og:image', base)) {
                    violations.push(refuse('og:image', `og:image is on the website's own host and the build did not write it: ${image}`));
                }
            }
            // A feed link must name a feed the build ships, and the
            // feed of the page's own locale when feeds are per locale.
            const linked: string[] = [];
            for (const href of feedHrefs(parsed)) {
                let target: string | null = null;
                try {
                    target = localTarget(href, page.file, base);
                } catch {
                    violations.push(refuse('feed', `malformed percent-encoding in a URL of the page: ${href}`));
                    continue;
                }
                const feed = target === null ? null : relative(target);
                if (feed === null || !feedFiles.includes(feed)) {
                    violations.push(refuse('feed', `feed link points at ${href}, which is not a feed the build ships`));
                } else {
                    linked.push(feed);
                }
            }
            const due = feedsFor(name);
            if (linked.length > 0 && due.length > 0 && !linked.some((feed) => due.includes(feed))) {
                violations.push(refuse('feed', `the page links ${linked.join(', ')} but the feed of its own locale is ${due.join(' or ')}`));
            }
        }

        if (page.indexable) {
            report.indexableCount += 1;
        } else {
            report.noindexCount += 1;
        }
        const refused = refusals(violations);
        const warned = violations.filter((violation) => violation.severity === 'warn');
        if (refused.length > 0) {
            report.failures.push({ file: name, violations: refused });
        }
        if (warned.length > 0) {
            report.warnings.push({ file: name, violations: warned });
        }
        if (page.indexable && page.kind === 'page') {
            contentPages += 1;
            contentPagesWarning += warned.length > 0 ? 1 : 0;
        }
    }

    if (contentPages >= MIN_PAGES_FOR_WARNING_SHARE && contentPagesWarning > contentPages * MAX_WARNING_SHARE) {
        report.failures.push({
            file: WHOLE_BUILD,
            violations: [refuse('payload', `${contentPagesWarning} of ${contentPages} indexable content pages only warn`
                + ` (more than ${MAX_WARNING_SHARE * 100}%): a template or a payload record that forgot on every page at once`)],
        });
    }

    report.failures.sort((a, b) => a.file.localeCompare(b.file));
    report.warnings.sort((a, b) => a.file.localeCompare(b.file));

    return report;
}

function groupedByRule(pages: PageReport[]): string[] {
    const byRule = new Map<string, string[]>();
    for (const page of pages) {
        for (const violation of page.violations) {
            const list = byRule.get(violation.rule) ?? [];
            list.push(`    ${page.file}: ${violation.message}`);
            byRule.set(violation.rule, list);
        }
    }

    return [...byRule.entries()].flatMap(([rule, entries]) => [`  ${rule} (${entries.length})`, ...entries]);
}

/**
 * Human-readable verdict: the refusals, then the warnings, one line
 * per page and rule, grouped by rule, then what was and was not read.
 */
export function formatBuildReport(report: BuildReport): string {
    const lines: string[] = [];
    if (report.failures.length > 0) {
        lines.push('REFUSED');
        lines.push(...groupedByRule(report.failures));
    }
    if (report.warnings.length > 0) {
        lines.push('WARNING, not refused: the API payload carries no value for these tags');
        lines.push(...groupedByRule(report.warnings));
    }
    lines.push(
        `${report.indexableCount} indexable page(s) checked`
        + `, ${report.noindexCount} noindex page(s) checked for favicon and robots only`
        + `, ${report.redirectCount} redirect(s)`
        + `, ${report.nonDocuments.length} non-document file(s) skipped`
        + (report.nonDocuments.length > 0 ? ` (${report.nonDocuments.join(', ')})` : '')
        + `; ${report.failures.length} refused, ${report.warnings.length} with warnings`
        + `; feed ${report.hasFeed ? 'expected' : 'not shipped'}`,
    );
    return lines.join('\n');
}
