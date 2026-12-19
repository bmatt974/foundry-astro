/**
 * Where the server side of a website sends what it collects: the click
 * beacon, a contact message, a newsletter sign-up or one of its links.
 * The ONE place that knows the address.
 *
 *   FOUNDRY_EVENTS_URL   the base of the receiving end, e.g.
 *                        `https://relay.example/events`. Each event is
 *                        posted to `{base}/{endpoint}`.
 *   FOUNDRY_API_URL      the fallback, for a deployment whose server
 *                        side reaches the Foundry API itself (local
 *                        dev, the Node server): `{api}/events`.
 *
 * The receiving end is called by this server side ONLY, never by a
 * visitor's browser: no page, no script and no response of a website
 * ever carries this address. On an edge deployment it is a run-time
 * setting of the worker, read on each request and never written into
 * the bundle; the Foundry API itself stays out of reach of the
 * internet, and a public relay stands at this address.
 *
 * MUST stay dependency-free: the edge worker bundles it.
 */

export type EventsEndpoint =
    | 'clicks'
    | 'contact-messages'
    | 'newsletter/subscriptions'
    | 'newsletter/links';

/**
 * `import.meta.env` is Vite's channel (builds and dev); `process.env`
 * covers the edge worker (its run-time settings) and plain-Node
 * contexts (node:test). The optional chain keeps the module loadable
 * in all three.
 */
function setting(name: 'FOUNDRY_EVENTS_URL' | 'FOUNDRY_API_URL'): string | null {
    const value = import.meta.env?.[name]
        ?? (typeof process !== 'undefined' ? process.env[name] : undefined);
    return typeof value === 'string' && value.trim() !== '' ? value.trim().replace(/\/+$/, '') : null;
}

/** The base every event is posted under, null when nothing is configured. */
export function eventsBaseUrl(): string | null {
    const base = setting('FOUNDRY_EVENTS_URL');
    if (base !== null) {
        return base;
    }
    const api = setting('FOUNDRY_API_URL');
    return api === null ? null : `${api}/events`;
}

/** The address of one endpoint, null when nothing is configured. */
export function eventsUrl(endpoint: EventsEndpoint): string | null {
    const base = eventsBaseUrl();
    return base === null ? null : `${base}/${endpoint}`;
}
