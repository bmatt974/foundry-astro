/**
 * Forms of the `wp-classic` theme: the WordPress comment form markup,
 * answered in the shape of `wp_send_json_success()` /
 * `wp_send_json_error()`, or with the page of `wp_die()`.
 *
 * The contact form posts to an address shaped like Contact Form 7's,
 * not to `/wp-comments-post.php`: every bot of the web posts there,
 * and on an edge deployment an address the worker does not own costs
 * it nothing.
 */
import { escapeHtml, uncached } from '../../lib/form-relay.ts';
import type { FormDialect } from '../../lib/forms/dialect.ts';
import { hexAlphabet } from '../../lib/forms/opaque.ts';

const reply = (success: boolean, data: Record<string, string>, status: number): Response =>
    uncached(JSON.stringify({ success, data }), 'application/json; charset=UTF-8', status);

const dialect: FormDialect = {
    theme: 'wp-classic',
    contact: {
        path: '/wp-json/contact-form-7/v1/contact-forms/5/feedback',
        fields: { context: 'comment_form', stamp: 'comment_time', honeypot: 'comment_extra', name: 'author', email: 'email', subject: 'comment_subject', message: 'comment' },
        subjects: { general: 'general-enquiry', report_content: 'content-report', my_data: 'personal-data' },
    },
    newsletter: {
        path: '/wp-admin/admin-post.php',
        fields: { context: 'subscriber_form', stamp: 'subscriber_time', honeypot: 'subscriber_extra', email: 'subscriber_email', partnerOffers: 'subscriber_partners', wording: 'subscriber_terms' },
        partnerOffersValue: '1',
    },

    alphabet: hexAlphabet,
    contextPrefix: '',

    stampAsked: (url) => url.searchParams.get('comment_form') ?? url.searchParams.get('subscriber_form'),
    stampReply: (stamp, status) => reply(stamp !== null, stamp === null ? {} : { time: stamp }, status),

    isScripted: (request) => request.headers.get('x-requested-with') === 'XMLHttpRequest',
    outcomeReply: ({ ok, sentence, status }) => reply(ok, { message: sentence }, status),

    receiptParam: 'moderation-hash',
    page: ({ ok, sentence, locale, extra }) => `<!DOCTYPE html>
<html lang="${escapeHtml(locale)}">
<head>
	<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
	<meta name="viewport" content="width=device-width">
	<meta name='robots' content='noindex, nofollow' />
	<title>${escapeHtml(sentence)}</title>
	<style type="text/css">
		html { background: #f1f1f1; }
		body { background: #fff; border: 1px solid #ccd0d4; color: #444; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen-Sans, Ubuntu, Cantarell, "Helvetica Neue", sans-serif; margin: 2em auto; padding: 1em 2em; max-width: 700px; }
		#error-page { margin-top: 50px; }
		#error-page p, #error-page .wp-die-message { font-size: 14px; line-height: 1.5; margin: 25px 0 20px; }
	</style>
</head>
<body id="error-page">
	<div class="wp-die-message" role="${ok ? 'status' : 'alert'}">${escapeHtml(sentence)}</div>
	${extra}
</body>
</html>`,
    linkButton: {
        name: 'action',
        value: 'confirm',
        html: (label) => `<input type="hidden" name="action" value="confirm" /><p class="submit"><input type="submit" class="button button-primary" value="${label}" /></p>`,
    },
};

export default dialect;
