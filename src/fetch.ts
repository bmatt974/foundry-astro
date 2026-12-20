/**
 * Entry of every request Astro renders (`src/fetch.ts` is a name Astro
 * reserves for it). It does what Astro does by default, minus the trust
 * in `X-Forwarded-Host` and `X-Forwarded-Port`.
 *
 * A server that answers every website must accept any `Host`
 * (`security.allowedDomains` in `astro.config.mjs`), and Astro then
 * accepts any forwarded host as well: whoever can write that header
 * would choose the website, and where its link map is fetched from.
 * Astro has no setting for one without the other. The headers are
 * removed from the request itself, which the error pages reuse.
 */
import { astro, FetchState } from 'astro/fetch';

export default {
    fetch(request: Request): Promise<Response> {
        request.headers.delete('x-forwarded-host');
        request.headers.delete('x-forwarded-port');

        return astro(new FetchState(request));
    },
};
