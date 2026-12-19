/**
 * Forms of the `bootstrap-classic` theme: a purchased Bootstrap
 * template with its `forms/*.php` scripts, posted to by XMLHttpRequest
 * and answering one word of plain text.
 */
import { escapeHtml, uncached } from '../../lib/form-relay.ts';
import type { FormDialect } from '../../lib/forms/dialect.ts';
import { base64Alphabet } from '../../lib/forms/opaque.ts';

const reply = (body: string, status: number): Response => uncached(body, 'text/plain; charset=utf-8', status);

const dialect: FormDialect = {
    theme: 'bootstrap-classic',
    contact: {
        path: '/forms/contact.php',
        fields: { context: 'form_key', stamp: 'form_time', honeypot: 'remarks', name: 'name', email: 'email', subject: 'subject', message: 'message' },
        subjects: { general: '1', report_content: '2', my_data: '3' },
    },
    newsletter: {
        path: '/forms/newsletter.php',
        fields: { context: 'form_key', stamp: 'form_time', honeypot: 'remarks', email: 'email', partnerOffers: 'offers', wording: 'terms' },
        partnerOffersValue: '1',
    },

    alphabet: base64Alphabet,
    contextPrefix: '',

    stampAsked: (url) => url.searchParams.get('form_key'),
    stampReply: (stamp, status) => reply(stamp ?? '', status),

    isScripted: (request) => request.headers.get('x-requested-with') === 'XMLHttpRequest',
    outcomeReply: ({ ok, sentence, status }) => reply(ok ? 'OK' : sentence, status),

    receiptParam: 'sent',
    page: ({ ok, sentence, locale, extra }) => `<!doctype html>
<html lang="${escapeHtml(locale)}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>${escapeHtml(sentence)}</title>
    <link href="/vendor/bootstrap/bootstrap.min.css" rel="stylesheet">
  </head>
  <body>
    <div class="container py-5">
      <div class="alert alert-secondary" role="${ok ? 'status' : 'alert'}">${escapeHtml(sentence)}</div>
      ${extra}
    </div>
  </body>
</html>`,
    linkButton: {
        name: 'go',
        value: '1',
        html: (label) => `<button type="submit" name="go" value="1" class="btn btn-primary">${label}</button>`,
    },
};

export default dialect;
