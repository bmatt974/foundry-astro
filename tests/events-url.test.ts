/**
 * The one address the server side of a website sends its events to
 * (lib/events-url.ts): the run-time setting first, the API as the
 * fallback, and nothing at all when neither is set.
 *
 * Run: `npm test`.
 */
import { afterEach, beforeEach, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { eventsBaseUrl, eventsUrl } from '../src/lib/events-url.ts';
import { resolveEventsUrl } from '../src/lib/form-relay.ts';

const saved = { events: process.env.FOUNDRY_EVENTS_URL, api: process.env.FOUNDRY_API_URL };

beforeEach(() => {
    delete process.env.FOUNDRY_EVENTS_URL;
    delete process.env.FOUNDRY_API_URL;
});

afterEach(() => {
    for (const [name, value] of [['FOUNDRY_EVENTS_URL', saved.events], ['FOUNDRY_API_URL', saved.api]] as const) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});

test('eventsUrl: nothing configured means no address, for every endpoint', () => {
    assert.equal(eventsBaseUrl(), null);
    assert.equal(eventsUrl('clicks'), null);
    assert.equal(resolveEventsUrl('contact-messages'), null);
});

test('eventsUrl: without a dedicated setting the events go under the API, as before', () => {
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1/';

    assert.equal(eventsUrl('clicks'), 'https://foundry.example/api/v1/events/clicks');
    assert.equal(eventsUrl('contact-messages'), 'https://foundry.example/api/v1/events/contact-messages');
    assert.equal(eventsUrl('newsletter/subscriptions'), 'https://foundry.example/api/v1/events/newsletter/subscriptions');
    assert.equal(eventsUrl('newsletter/links'), 'https://foundry.example/api/v1/events/newsletter/links');
});

test('eventsUrl: the dedicated setting wins over the API, for every endpoint at once', () => {
    process.env.FOUNDRY_API_URL = 'https://foundry.example/api/v1';
    process.env.FOUNDRY_EVENTS_URL = ' https://relay.example/in// ';

    for (const endpoint of ['clicks', 'contact-messages', 'newsletter/subscriptions', 'newsletter/links'] as const) {
        assert.equal(eventsUrl(endpoint), `https://relay.example/in/${endpoint}`);
    }
});

test('resolveEventsUrl: a form is only ever sent over https, loopback aside', () => {
    process.env.FOUNDRY_EVENTS_URL = 'http://relay.example/in';
    assert.equal(resolveEventsUrl('contact-messages'), null, 'plain http to a public host carries the secret in clear');

    process.env.FOUNDRY_EVENTS_URL = 'http://127.0.0.1:8791/events';
    assert.equal(resolveEventsUrl('contact-messages'), 'http://127.0.0.1:8791/events/contact-messages');

    process.env.FOUNDRY_EVENTS_URL = 'not a url';
    assert.equal(resolveEventsUrl('contact-messages'), null);
});
