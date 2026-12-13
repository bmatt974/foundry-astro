/**
 * The visitor's address, as a rate limit may rely on it. The ONE place
 * that decides which address is trustworthy.
 *
 * Every header a client sends can be forged, `X-Forwarded-For` first:
 * its leftmost entry is whatever the client wrote. (Astro's own
 * `clientAddress` can be that same leftmost entry on the Node adapter,
 * so it is not trusted blindly either.) Only the hop that the
 * deployment's own edge writes is an address the visitor does not
 * choose, and only the deployment knows which hop that is.
 *
 * DEPLOYMENT REQUIREMENT: set `TRUSTED_CLIENT_IP_HEADER` to how this
 * website's edge reports the visitor:
 *
 *   cf-connecting-ip           behind Cloudflare
 *   x-nf-client-connection-ip  on Netlify
 *   fly-client-ip, x-real-ip…  any header the edge SETS (it must
 *                              overwrite what the client sent)
 *   x-forwarded-for            behind a reverse proxy that APPENDS the
 *                              address it saw: the rightmost entry is
 *                              used, never the leftmost
 *   connection                 no proxy at all: the socket address
 *
 * Unset, or when the named header is missing or is not an address,
 * there is no trustworthy address and this returns null. Callers must
 * then fall back to a strict limit shared by everybody, never to no
 * limit.
 *
 * `lib/geoip.ts#parseClientIp` (leftmost `X-Forwarded-For`) is a
 * different function for a different job: it guesses a country for
 * the affiliate redirect, where a forged address only changes which
 * partner page the forger lands on.
 */

function env(name: 'TRUSTED_CLIENT_IP_HEADER'): string | null {
    const value = import.meta.env?.[name]
        ?? (typeof process !== 'undefined' ? process.env[name] : undefined);
    return typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : null;
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV6 = /^(?=.*:)[0-9a-f:]{2,39}(?:%[0-9a-z]+)?$/i;

/** An IPv4 or IPv6 address, brackets and port of a forwarded entry removed. */
function asAddress(raw: string | null | undefined): string | null {
    let value = (raw ?? '').trim();
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
    if (bracketed) {
        value = bracketed[1];
    } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) {
        value = value.slice(0, value.lastIndexOf(':'));
    }
    if (value.toLowerCase().startsWith('::ffff:') && IPV4.test(value.slice(7))) {
        value = value.slice(7);
    }

    return IPV4.test(value) || IPV6.test(value) ? value : null;
}

export function trustedClientAddress(headers: Headers, clientAddress?: string | null): string | null {
    const source = env('TRUSTED_CLIENT_IP_HEADER');
    if (source === null) {
        return null;
    }

    if (source === 'connection') {
        // With no proxy in front nobody legitimate adds this header; when
        // it is there, the adapter may have derived `clientAddress` from it.
        return headers.has('x-forwarded-for') ? null : asAddress(clientAddress);
    }

    const value = headers.get(source);
    if (value === null) {
        return null;
    }

    return source === 'x-forwarded-for' ? asAddress(value.split(',').pop()) : asAddress(value);
}
