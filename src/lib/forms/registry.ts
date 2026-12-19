/**
 * The form dialect of each theme. Server side only: a page imports the
 * dialect of its own theme, the browser gets none of this.
 */
import basic from '../../themes/basic/form-dialect.ts';
import bootstrapClassic from '../../themes/bootstrap-classic/form-dialect.ts';
import drupalBartik from '../../themes/drupal-bartik/form-dialect.ts';
import wpClassic from '../../themes/wp-classic/form-dialect.ts';
import type { FormDialect } from './dialect.ts';

const DIALECTS: Record<string, FormDialect> = {
    basic,
    'bootstrap-classic': bootstrapClassic,
    'drupal-bartik': drupalBartik,
    'wp-classic': wpClassic,
};

export function formDialectTemplates(): string[] {
    return Object.keys(DIALECTS);
}

/** Unknown or missing names fall back to `basic`, exactly like `getTheme()`: the form is read as the theme that printed it. */
export function formDialectOf(template: string | null | undefined): FormDialect {
    return template && Object.hasOwn(DIALECTS, template) ? DIALECTS[template] : DIALECTS.basic;
}
