/**
 * Server side of the contact form: forwards one message to the Foundry
 * API, with the website's own secret. A browser never talks to
 * Foundry, and no page carries an address.
 *
 * Which request is a contact message, and how its visitor is answered,
 * is `forms/gateway.ts` reading the dialect of the website's theme.
 *
 * Why two tokens. Pages are static: the token printed in the page is
 * as old as the build and the same for every visitor, so it proves
 * where the form comes from and nothing about this visitor. The stamp
 * is what dates the typing and makes a submission single-use; it is
 * signed here, with the secret this server shares with Foundry, and
 * checked there. A visitor without JavaScript has no stamp: the
 * message goes through and Foundry weighs the absence.
 *
 * What the visitor is told, decided explicitly: "sent" ONLY when
 * Foundry answered that it stored THIS message (HTTP 200 with
 * `{"status": "stored"}`; a bare 2xx from a proxy or a login page is
 * not that). Refused, rate limited, unreachable, timed out, not
 * configured: all end on the same "not sent", which never says why.
 * Unlike the click beacon, this request is awaited.
 *
 * A message Foundry classifies as spam is answered like any other, so
 * it is confirmed like any other.
 */
import {
    createSenderGate,
    forward,
    isStored,
    refusalStatus,
    relaySecret,
    resolveEventsUrl,
    visitorContext,
    visitorOf,
    type FormRequest,
} from './form-relay.ts';
import type { Submission } from './forms/dialect.ts';

/** The first, in-process limits; Foundry counts again, durably. */
const senders = createSenderGate({ perSender: 5, withoutAddress: 5, perWebsite: 60 });

/** Test seam: forget every counted submission. */
export function __resetContactRateLimits(): void {
    senders.reset();
}

/** Where a contact message is forwarded, null when no usable API is configured. */
export function resolveCollectorUrl(): string | null {
    return resolveEventsUrl('contact-messages');
}

/**
 * Forward one message to Foundry.
 *
 * @returns 200 when Foundry said it stored it, the status of the refusal otherwise
 */
export async function relayContactMessage(submission: Submission, { request, url, clientAddress }: FormRequest): Promise<number> {
    const secret = relaySecret();
    const collectorUrl = resolveCollectorUrl();
    if (!collectorUrl || !secret) {
        return 503;
    }

    const visitor = visitorOf(request, url, clientAddress);
    if (!(await senders.allow(visitor.ip, visitor.host, secret))) {
        return 429;
    }

    const forwarded = await forward(collectorUrl, secret, {
        token: submission.token,
        stamp: submission.stamp,
        locale: submission.locale,
        page: submission.page,
        ...(await visitorContext(request, visitor)),
        fields: submission.fields,
    });

    return (await isStored(forwarded)) ? 200 : refusalStatus(forwarded);
}
