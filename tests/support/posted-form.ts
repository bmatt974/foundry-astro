/** A form as a browser posts it, under the names of one theme's dialect. */
import type { ContactFields, FormKind, NewsletterFields } from '../../src/lib/forms/dialect.ts';
import { formDialectOf } from '../../src/lib/forms/registry.ts';
import { printForm, printStamp } from '../../src/lib/forms/submission.ts';

export const TOKEN = `f1.42.1797156000.${'a'.repeat(64)}`;
export const WORDING = `eyJsYW5ndWFnZSI6ImZyIn0.${'b'.repeat(64)}`;

export interface Typed {
    name?: string;
    email?: string;
    subject?: string;
    message?: string;
    honeypot?: string;
    partnerOffers?: boolean;
    /** As the API signs it; empty when no script asked for one. */
    stamp?: string;
    locale?: string;
    page?: string;
}

export function postedForm(template: string, kind: FormKind, typed: Typed = {}): { action: string; fields: Record<string, string> } {
    const dialect = formDialectOf(template);
    const page = typed.page ?? '/fr/contact';
    const wire = printForm(dialect, kind, { token: TOKEN, ...(kind === 'newsletter' ? { wording: WORDING } : {}) }, { locale: typed.locale ?? 'fr', page })!;
    const names = dialect[kind].fields;
    const fields: Record<string, string> = {
        [names.context]: wire.context,
        [names.stamp]: typed.stamp ? printStamp(dialect, typed.stamp)! : '',
        [names.honeypot]: typed.honeypot ?? '',
        [names.email]: typed.email ?? 'visitor@placeholder.invalid',
    };
    if (kind === 'contact') {
        const { name, subject, message } = names as ContactFields;
        fields[name] = typed.name ?? 'Jane Visitor';
        fields[subject] = typed.subject ?? dialect.contact.subjects?.general ?? 'Opening hours';
        fields[message] = typed.message ?? 'Is the price still right?';
    } else {
        const { partnerOffers, wording } = names as NewsletterFields;
        fields[wording] = wire.wording;
        if (typed.partnerOffers) {
            fields[partnerOffers] = dialect.newsletter.partnerOffersValue;
        }
    }
    if (template === 'drupal-bartik') {
        fields.form_id = kind === 'contact' ? 'contact_message_feedback_form' : 'simplenews_subscriptions_block_7';
        fields.op = 'Send';
    }

    return { action: wire.action, fields };
}
