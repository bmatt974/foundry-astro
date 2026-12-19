/**
 * The one theme a public build of a website may contain
 * (`__ACTIVE_TEMPLATE__`, see `src/themes/registry.ts`). Without it
 * the bundler keeps every theme, and the scripts and styles of all of
 * them end up in the `/_astro/` folder of one website.
 */
import { formDialectTemplates } from './forms/registry.ts';

/** Same fallback as `getTheme()`: a website that names no theme we have is a `basic` one. */
export function pinnedTemplate(template: unknown): string {
    return typeof template === 'string' && formDialectTemplates().includes(template) ? template : 'basic';
}

/** Asks the CMS. Throws when it does not answer: a build that guessed would ship every theme. */
export async function resolveBuildTemplate(hostname: string, apiUrl: string): Promise<string> {
    const refused = (reason: string): Error => new Error(`Cannot tell the theme of ${hostname} (${reason}): its build would ship every theme.`);
    let response: Response;
    try {
        response = await fetch(`${apiUrl.replace(/\/+$/, '')}/resolve?host=${encodeURIComponent(hostname)}`, { headers: { Accept: 'application/json' } });
    } catch (error) {
        throw refused(error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) {
        throw refused(`HTTP ${response.status}`);
    }
    const body = (await response.json()) as { data?: { website?: { template?: unknown } } } | null;

    return pinnedTemplate(body?.data?.website?.template);
}
