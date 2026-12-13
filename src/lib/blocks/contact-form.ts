/**
 * Contact form block. Pure TS, no Astro markup: each theme's
 * `ContactForm.astro` imports from here and renders its own
 * CMS-authentic shape.
 *
 * The split of the dumb-front contract: the API decides the intro
 * sentence, where the form posts, the name of the honeypot field, the
 * subjects offered and the field lengths; the front only labels the
 * controls through its dictionaries. No address is involved anywhere:
 * the form posts to this website's own server side
 * (`lib/contact-form.ts`).
 */
import type { PageBlock } from '../foundry.ts';
import { CONTACT_STATUS_ERROR, CONTACT_STATUS_SENT } from '../contact-status.ts';
import { matchContactPath } from '../contact-paths.ts';
import { anchorIdFor } from '../toc.ts';

/** Subject slugs the dictionaries can label; any other is not offered. */
export const CONTACT_SUBJECTS = ['general', 'report_content', 'my_data'] as const;

export type ContactSubject = (typeof CONTACT_SUBJECTS)[number];

export interface ContactFormContent {
    title?: string;
    /** Markdown, one or two sentences written by the API. */
    intro?: string;
    /** Root-level path of this origin the form posts to. */
    action: string;
    /** Signed by the API at build time; opaque here. */
    token: string;
    /** Name of the field no person fills. */
    honeypot: string;
    subjects: ContactSubject[];
    limits: { name: number; email: number; message: number };
    anchorId?: string;
}

const DEFAULT_LIMITS = { name: 120, email: 254, message: 5000 };

/**
 * Null when the payload cannot make a working form: no token (the API
 * has no signing secret), or an action that is not one of the paths
 * the server side answers. A form that cannot be sent is not printed.
 */
export function parseContactForm(block: PageBlock): ContactFormContent | null {
    const content = (block.content ?? {}) as Record<string, unknown>;
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

    const action = text(content.action);
    const token = text(content.token);
    const honeypot = text(content.honeypot);
    if (!action || !token || !honeypot || !matchContactPath(action) || !/^[a-z][a-z0-9_]{1,31}$/.test(honeypot)) {
        return null;
    }

    const offered = Array.isArray(content.subjects) ? content.subjects : [];
    const subjects = CONTACT_SUBJECTS.filter((subject) => offered.includes(subject));
    if (subjects.length === 0) {
        return null;
    }

    const rawLimits = (content.limits ?? {}) as Record<string, unknown>;
    const limit = (key: keyof typeof DEFAULT_LIMITS): number => {
        const value = rawLimits[key];
        return Number.isInteger(value) && (value as number) > 0 ? (value as number) : DEFAULT_LIMITS[key];
    };

    const title = text(content.title);

    return {
        title,
        intro: text(content.intro),
        action,
        token,
        honeypot,
        subjects,
        limits: { name: limit('name'), email: limit('email'), message: limit('message') },
        anchorId: title ? anchorIdFor(block, title) : undefined,
    };
}

/**
 * The one style the form cannot work without, printed inline beside
 * it so that no theme stylesheet, purge step or bundler can drop it:
 * the honeypot row is moved out of sight (and is `aria-hidden`, out
 * of the tab order, in the markup). Not `display:none`, which the
 * simplest bots skip.
 */
export const CONTACT_FORM_STYLE = '[data-contact-alt]{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden}';

/**
 * What a script adds to a form that works without one:
 *
 *   - when the visitor first touches the form, it asks this website's
 *     server side for a timing stamp and puts it in the hidden field;
 *   - it posts the form by `fetch` and shows the outcome in place. On
 *     a failure nothing the visitor typed is lost, and the form can be
 *     sent again. "Sent" is shown only on `{ok: true}`, which the
 *     server side answers only when the API stored this very message.
 *
 * A stamp is good for one attempt: after a failed one it is dropped
 * and the retry goes without (the API weighs that lightly), instead of
 * being refused for a stamp already used.
 */
export const CONTACT_FORM_SCRIPT = `(function(){
var forms=document.querySelectorAll('form[data-contact-form]');
for(var i=0;i<forms.length;i++){(function(form){
var asked=false,busy=false;
function status(name){return form.parentNode.querySelector('[data-contact-status="'+name+'"]')}
function show(name){
var names=['${CONTACT_STATUS_SENT}','${CONTACT_STATUS_ERROR}'];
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
.then(function(sent){
busy=false;if(button)button.disabled=false;
if(form.elements['stamp'])form.elements['stamp'].value='';
if(sent){form.reset();form.hidden=true}
show(sent?'${CONTACT_STATUS_SENT}':'${CONTACT_STATUS_ERROR}');
});
});
})(forms[i]);}
})();`;
