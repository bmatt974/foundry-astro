/**
 * `robots.txt` rendering: the theme's template plus the rule every
 * website needs whatever its theme.
 *
 * The affiliate redirect prefix is closed to crawlers here, at render
 * time, so the theme templates (anti-footprint configs) stay the plain
 * CMS look-alikes they are.
 *
 * Only the website's OWN prefix is listed. The redirector answers on
 * every prefix of `affiliate-prefixes.ts`, but the same six lines on
 * every website would be a block shared by the whole fleet and would
 * publish the prefix vocabulary. A prefix left behind by a change is
 * still covered by the redirector's 403 for declared crawlers.
 *
 * Dependency-free on purpose: unit-tested under plain `node --test`.
 */

/** The rule closing a website's affiliate redirect prefix. */
export function affiliateDisallowLine(sitePrefix: string): string {
    return `Disallow: /${sitePrefix}/`;
}

/**
 * Add `rule` at the end of the template's `User-agent: *` group: every
 * theme template has exactly one, closed by a blank line or by the
 * `Sitemap:` line. The template's own line ending is kept. A template
 * without the group gets one appended, so the rule is never lost.
 */
export function addRuleForAllAgents(template: string, rule: string): string {
    const eol = template.includes('\r\n') ? '\r\n' : '\n';
    const lines = template.split(eol);
    const groupStart = lines.findIndex((line) => /^user-agent\s*:\s*\*\s*$/i.test(line.trim()));
    if (groupStart === -1) {
        return `${template}${eol}User-agent: *${eol}${rule}${eol}`;
    }

    let insertAt = groupStart + 1;
    while (insertAt < lines.length && lines[insertAt].trim() !== '' && !/^sitemap\s*:/i.test(lines[insertAt].trim())) {
        insertAt++;
    }
    lines.splice(insertAt, 0, rule);
    return lines.join(eol);
}

/**
 * The full body served at `/robots.txt`: the theme template with its
 * sitemap placeholder filled and the website's redirect prefix closed.
 */
export function renderRobotsTxt(args: {
    template: string;
    sitemapUrl: string;
    sitePrefix: string;
}): string {
    const body = args.template.replaceAll('{sitemap_url}', args.sitemapUrl);
    return addRuleForAllAgents(body, affiliateDisallowLine(args.sitePrefix));
}
