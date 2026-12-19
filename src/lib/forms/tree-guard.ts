/**
 * Holds the forms of a built tree against the theme it was built with.
 *
 * A form whose address nothing answers looks fine and loses every
 * message, and so does a tree built before the addresses changed and
 * shipped again today. Both are refused here, at build time, and by
 * hand on any kept tree (`npm run check:forms -- dist/<hostname>/client`).
 *
 * A website also ships the form script of its own theme only: the
 * scripts of the others, side by side in `/_astro/`, would say which
 * websites come from the same workshop.
 */
import fs from 'node:fs';
import path from 'node:path';
import { formDialectOf, formDialectTemplates } from './registry.ts';

/** What is wrong with the forms of one page, empty when nothing is. */
export function formFailures(html: string, pagePath: string, template: string | null): string[] {
    const dialect = formDialectOf(template);
    const trimmed = (address: string): string => address.replace(/(.)\/$/, '$1');
    const answered = [dialect.contact, dialect.newsletter].map(({ path: own }) => trimmed(own ?? pagePath));

    return (html.match(/<form\b[^>]*>/gi) ?? [])
        .filter((tag) => /\smethod=["']?post\b/i.test(tag))
        .map((tag) => /\saction=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)?.slice(1).find((value) => value !== undefined) ?? '(no action)')
        .filter((action) => !answered.includes(trimmed(action)))
        .map((action) => `${pagePath}: a form posts to ${action}, which the theme ${template ?? 'basic'} does not answer`);
}

/**
 * @param clientDir   the served tree
 * @param themesDir   `src/themes`, where the script of each theme is
 */
export function formTreeFailures(clientDir: string, template: string | null, themesDir: string): string[] {
    const files = fs.readdirSync(clientDir, { recursive: true, encoding: 'utf-8' });
    const own = template !== null && formDialectTemplates().includes(template) ? template : 'basic';
    const foreign = new Map<string, string>();
    for (const theme of formDialectTemplates().filter((name) => name !== own)) {
        const scripts = path.join(themesDir, theme, 'scripts');
        for (const name of fs.readdirSync(scripts)) {
            foreign.set(fs.readFileSync(path.join(scripts, name), 'utf-8'), `${theme}/scripts/${name}`);
        }
    }

    return files.flatMap((file) => {
        const read = (): string => fs.readFileSync(path.join(clientDir, file), 'utf-8');
        if (file.endsWith('.html')) {
            return formFailures(read(), `/${file.split(path.sep).join('/').replace(/(?:^|\/)index\.html$/, '').replace(/\.html$/, '')}`, template);
        }
        const owner = file.endsWith('.js') ? foreign.get(read()) : undefined;

        return owner === undefined ? [] : [`/${file}: the script ${owner} of another theme is served by this ${own} website`];
    });
}
