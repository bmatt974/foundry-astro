/**
 * Forms of the `basic` theme: a hand-made website with a small JSON
 * endpoint per form, called by `fetch`.
 */
import { escapeHtml, uncached } from '../../lib/form-relay.ts';
import type { FormDialect } from '../../lib/forms/dialect.ts';
import { base64UrlAlphabet } from '../../lib/forms/opaque.ts';

const reply = (body: Record<string, unknown>, status: number): Response => uncached(JSON.stringify(body), 'application/json', status);

const dialect: FormDialect = {
    theme: 'basic',
    contact: {
        path: '/api/contact',
        fields: { context: 'form', stamp: 'opened', honeypot: 'aside', name: 'fullName', email: 'replyTo', subject: 'topic', message: 'body' },
        subjects: { general: 'question', report_content: 'problem', my_data: 'privacy' },
    },
    newsletter: {
        path: '/api/subscribe',
        fields: { context: 'form', stamp: 'opened', honeypot: 'aside', email: 'reader', partnerOffers: 'partners', wording: 'agreed' },
        partnerOffersValue: 'yes',
    },

    alphabet: base64UrlAlphabet,
    contextPrefix: '',

    stampAsked: (url) => url.searchParams.get('form'),
    stampReply: (stamp, status) => reply(stamp === null ? {} : { opened: stamp }, status),

    isScripted: (request) => (request.headers.get('accept') ?? '').includes('application/json'),
    outcomeReply: ({ ok, sentence, status }) => reply({ received: ok, note: sentence }, status),

    receiptParam: 'done',
    page: ({ ok, sentence, locale, extra }) => `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(sentence)}</title>
<style>body{font:1.05rem/1.6 ui-serif,Georgia,serif;max-width:36rem;margin:15vh auto;padding:0 1.25rem;color:#1c1410;background:#fbf8f5}</style>
</head>
<body>
<main>
<p role="${ok ? 'status' : 'alert'}">${escapeHtml(sentence)}</p>
${extra}
</main>
</body>
</html>`,
    linkButton: {
        name: 'intent',
        value: 'proceed',
        html: (label) => `<input type="hidden" name="intent" value="proceed"><button>${label}</button>`,
    },
};

export default dialect;
