/**
 * Newsletter sign-up block. Pure TS, no Astro markup: each theme's
 * `NewsletterSignup.astro` imports from here and renders its own
 * CMS-authentic shape.
 *
 * The split of the dumb-front contract: every sentence a visitor
 * AGREES to is the API's (the intro, the wording of the partner-offers
 * box, the legal line), and travels back with the form inside
 * `wording`, sealed by the API, so what is stored as proof of consent
 * is what was printed. The front only labels the controls (the
 * address field, the button, the two status lines) through its
 * dictionaries.
 *
 * The box is NEVER ticked by the markup: partner offers are a choice
 * the visitor makes, and the address alone subscribes.
 */
import type { PageBlock } from '../foundry.ts';
import { NEWSLETTER_STATUS_ERROR, NEWSLETTER_STATUS_PENDING, matchNewsletterPath } from '../newsletter-paths.ts';
import { anchorIdFor } from '../toc.ts';

export interface NewsletterSignupContent {
    title?: string;
    /** Markdown, one or two sentences written by the API: what subscribing means. */
    intro: string;
    /** Plain text: the exact wording of the optional partner-offers box. */
    partnerLabel: string;
    /** Markdown: the line under the form (confirmation, leaving, privacy page). */
    legal: string;
    /** Root-level path of this origin the form posts to. */
    action: string;
    /** Signed by the API at build time; opaque here. */
    token: string;
    /** Name of the field no person fills. */
    honeypot: string;
    /** The three texts above, sealed by the API; opaque here, posted back untouched. */
    wording: string;
    limits: { email: number };
    /** Distinguishes the ids of two sign-up blocks on one page. */
    uid: string;
    anchorId?: string;
}

const DEFAULT_EMAIL_LIMIT = 254;

/**
 * Null when the payload cannot make a working, provable sign-up: no
 * token, an action the server side does not answer, or any of the
 * consent texts or their seal missing. A form whose consent could not
 * be proven is not printed.
 */
export function parseNewsletterSignup(block: PageBlock): NewsletterSignupContent | null {
    const content = (block.content ?? {}) as Record<string, unknown>;
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined);

    const action = text(content.action);
    const token = text(content.token);
    const honeypot = text(content.honeypot);
    const wording = text(content.wording);
    const intro = text(content.intro);
    const partnerLabel = text(content.partner_label);
    const legal = text(content.legal);
    if (!action || !token || !honeypot || !wording || !intro || !partnerLabel || !legal) {
        return null;
    }
    if (!matchNewsletterPath(action) || !/^[a-z][a-z0-9_]{1,31}$/.test(honeypot) || !/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(wording)) {
        return null;
    }

    const rawLimit = ((content.limits ?? {}) as Record<string, unknown>).email;
    const title = text(content.title);

    return {
        title,
        intro,
        partnerLabel,
        legal,
        action,
        token,
        honeypot,
        wording,
        limits: { email: Number.isInteger(rawLimit) && (rawLimit as number) > 0 ? (rawLimit as number) : DEFAULT_EMAIL_LIMIT },
        uid: String(block.id ?? block.position ?? 0).replace(/[^A-Za-z0-9_-]/g, ''),
        anchorId: title ? anchorIdFor(block, title) : undefined,
    };
}

/**
 * The one style the form cannot work without, printed inline beside
 * it: the honeypot row is moved out of sight (and is `aria-hidden`,
 * out of the tab order, in the markup). Not `display:none`, which the
 * simplest bots skip.
 */
export const NEWSLETTER_SIGNUP_STYLE = '[data-signup-alt]{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}';

/**
 * What a script adds to a form that works without one:
 *
 *   - when the visitor first touches the form, it asks this website's
 *     server side for a timing stamp and puts it in the hidden field;
 *   - it posts the form by `fetch` and shows the outcome in place.
 *     "Check your inbox" is shown only on `{ok: true}`, which the
 *     server side answers only when the API took the request. On a
 *     refusal the form stays as it is: the address typed and the box
 *     as the visitor left it, ready to be sent again.
 *
 * A stamp is good for one attempt: after a failed one it is dropped
 * and the retry goes without. The API accepts that: a stamp can only
 * get a sign-up refused (forged, used twice, or younger than a person
 * types); a sign-up that carries none is taken like any other.
 */
export const NEWSLETTER_SIGNUP_SCRIPT = `(function(){
var forms=document.querySelectorAll('form[data-signup-form]');
for(var i=0;i<forms.length;i++){(function(form){
var asked=false,busy=false;
function status(name){return form.parentNode.querySelector('[data-signup-status="'+name+'"]')}
function show(name){
var names=['${NEWSLETTER_STATUS_PENDING}','${NEWSLETTER_STATUS_ERROR}'];
for(var n=0;n<names.length;n++){var line=status(names[n]);if(line)line.hidden=names[n]!==name}
var shown=status(name);if(shown&&shown.focus)shown.focus();
}
form.addEventListener('focusin',function(){
if(asked)return;asked=true;
var token=form.elements['token'],stamp=form.elements['stamp'];
if(!token||!stamp||!window.fetch)return;
fetch(form.getAttribute('action')+'?t='+encodeURIComponent(token.value),{headers:{Accept:'application/json'}})
.then(function(r){return r.ok?r.json():null})
.then(function(d){if(d&&d.stamp)stamp.value=d.stamp})
.catch(function(){});
});
form.addEventListener('submit',function(event){
if(!window.fetch||!window.FormData||!window.URLSearchParams)return;
event.preventDefault();
if(busy)return;busy=true;
var button=form.querySelector('[type="submit"]');if(button)button.disabled=true;
fetch(form.getAttribute('action'),{method:'POST',headers:{Accept:'application/json'},body:new URLSearchParams(new FormData(form))})
.then(function(r){return r.json().then(function(d){return r.status===200&&!!d&&d.ok===true},function(){return false})})
.catch(function(){return false})
.then(function(taken){
busy=false;if(button)button.disabled=false;
if(form.elements['stamp'])form.elements['stamp'].value='';
if(taken){form.reset();form.hidden=true}
show(taken?'${NEWSLETTER_STATUS_PENDING}':'${NEWSLETTER_STATUS_ERROR}');
});
});
})(forms[i]);}
})();`;
