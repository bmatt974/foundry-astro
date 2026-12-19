/**
 * Forms of the `drupal-bartik` theme, on the model of three modules a
 * Drupal website hosts itself: the core Contact form, Simplenews for
 * the newsletter, and Honeypot for the protection of both.
 *
 *   form_build_id   an opaque value per render: carries our form token
 *   honeypot_time   `{time}|{signature}`: carries our timing stamp
 *   url             Honeypot's own "leave this field blank"
 *   form_id         names the form
 *
 * The contact form posts to the page it is on, as Drupal's do. The
 * newsletter block has one address of its own instead: it may be at
 * the foot of every page, and on an edge deployment a page that takes
 * a post costs a worker request each time it is read.
 *
 * There is no `form_token`: Drupal prints none to an anonymous visitor.
 * The script talks in Drupal's AJAX commands (`invoke`, `message`).
 */
import { escapeHtml, uncached } from '../../lib/form-relay.ts';
import type { FormDialect } from '../../lib/forms/dialect.ts';
import { base64UrlAlphabet } from '../../lib/forms/opaque.ts';

export const CONTACT_FORM_ID = 'contact_message_feedback_form';
/** Followed by the id of the block. */
export const NEWSLETTER_FORM_ID = 'simplenews_subscriptions_block_';

const commands = (list: Record<string, unknown>[], status: number): Response => uncached(JSON.stringify(list), 'application/json', status);

const dialect: FormDialect = {
    theme: 'drupal-bartik',
    contact: {
        path: null,
        marker: { field: 'form_id', pattern: new RegExp(`^${CONTACT_FORM_ID}$`) },
        fields: { context: 'form_build_id', stamp: 'honeypot_time', honeypot: 'url', name: 'name', email: 'mail', subject: 'subject[0][value]', message: 'message[0][value]' },
        subjects: null,
    },
    newsletter: {
        path: '/newsletter/subscriptions',
        marker: { field: 'form_id', pattern: new RegExp(`^${NEWSLETTER_FORM_ID}[A-Za-z0-9_-]+$`) },
        fields: { context: 'form_build_id', stamp: 'honeypot_time', honeypot: 'url', email: 'mail[0][value]', partnerOffers: 'subscriptions[partners]', wording: 'consent' },
        partnerOffersValue: 'partners',
    },

    alphabet: base64UrlAlphabet,
    contextPrefix: 'form-',
    dressStamp: {
        write: (opaque, issuedAt) => `${issuedAt}|${opaque}`,
        read: (value) => value.slice(value.indexOf('|') + 1),
    },

    stampAsked: (url, form) => {
        const asked = form?.get('_triggering_element_name') === 'honeypot_time' ? form.get('form_build_id') : null;
        return typeof asked === 'string' ? asked : null;
    },
    stampReply: (stamp, status) => commands(stamp === null ? [] : [{ command: 'invoke', selector: '[name="honeypot_time"]', method: 'val', args: [stamp] }], status),

    isScripted: (request, url) => url.searchParams.get('_wrapper_format') === 'drupal_ajax',
    outcomeReply: ({ ok, sentence, status }) => commands([{
        command: 'message',
        message: sentence,
        messageWrapperQuerySelector: null,
        messageOptions: { type: ok ? 'status' : 'error' },
        clearPrevious: true,
    }], status),

    receiptParam: 'message',
    page: ({ ok, sentence, locale, extra }) => `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}">
  <head>
    <meta charset="utf-8" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(sentence)}</title>
    <style media="all">
.maintenance-page{margin:0;padding:3rem 1rem;background:#f6f6f2;font-family:Georgia,"Times New Roman",Times,serif;color:#3b3b3b}
.maintenance-page .layout-container{max-width:44rem;margin:0 auto;padding:1.5rem;background:#fff;border:1px solid #d3d7d9}
.messages{padding:.9375rem 1.25rem;border:1px solid;border-left-width:8px;border-radius:2px}
.messages--status{color:#325e1c;background:#f3faef;border-color:#77b259}
.messages--error{color:#a51b00;background:#fcf4f2;border-color:#e62600}
    </style>
  </head>
  <body class="maintenance-page">
    <div class="layout-container">
      <main role="main">
        <div data-drupal-messages>
          <div role="${ok ? 'status' : 'alert'}" class="messages messages--${ok ? 'status' : 'error'}">${escapeHtml(sentence)}</div>
        </div>
        ${extra}
      </main>
    </div>
  </body>
</html>`,
    linkButton: {
        name: 'form_id',
        value: 'simplenews_confirm_form',
        html: (label) => `<input type="hidden" name="form_id" value="simplenews_confirm_form" /><div class="form-actions js-form-wrapper form-wrapper"><input type="submit" name="op" value="${label}" class="button button--primary js-form-submit form-submit" /></div>`,
    },
};

export default dialect;
