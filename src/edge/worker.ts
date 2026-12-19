/**
 * The server side of a website deployed as static files on an edge
 * runtime (Cloudflare Workers with static assets). The pages, the
 * sitemaps and `robots.txt` are files of the deployment; this worker
 * answers only what a file cannot:
 *
 *   /{prefix}/{code}     the affiliate redirect (lib/affiliate-redirect.ts)
 *   the website's forms  contact form, newsletter sign-up and the
 *                        links of its mails      (lib/forms/gateway.ts)
 *
 * The deployment's configuration sends those addresses here first
 * (`lib/edge-config.ts`); every other one is answered by the static
 * files, 404 page included, without running this worker. What reaches
 * it and is not its own (a page that carries a form, when it is only
 * read) is handed back to them.
 *
 * It is the same code the middleware dispatches to on the Node server
 * (`src/middleware.ts`): one behaviour, two runtimes. No Astro, no
 * theme and no page rendering are bundled.
 *
 * Run-time settings, read on each request and never written into the
 * bundle (wrangler bundles this file straight from the sources, where
 * `import.meta.env` does not exist):
 *
 *   FOUNDRY_EVENTS_URL        where clicks and forms are sent
 *                             (lib/events-url.ts). Called by this
 *                             worker only, never by a browser.
 *   FOUNDRY_CONTACT_SECRET    this website's own secret (the deployer
 *                             derives one per website), sent with the
 *                             forms and with the click beacon. A SECRET
 *                             of the deployment.
 *   TRUSTED_CLIENT_IP_HEADER  `cf-connecting-ip` (lib/client-address.ts).
 *   WEBSITE_TEMPLATE          the theme the pages were built with: where
 *                             its forms post and what their fields are
 *                             called. Written by the build.
 *
 * They reach the modules through `process.env`, which the runtime
 * fills from the deployment's variables and secrets when the
 * `nodejs_compat` flag is on (it is, in the generated configuration).
 *
 * A click is redirected whatever the state of the receiving end: the
 * beacon is sent after the answer and its failure only costs the count.
 */
import { matchAffiliateClickPath, redirectClick } from '../lib/affiliate-redirect.ts';
import type { AssetFetcher } from '../lib/affiliate.ts';
import { handleFormRequest } from '../lib/forms/gateway.ts';

export interface EdgeEnv {
    /** The static files of this very deployment. */
    ASSETS: { fetch(request: Request): Promise<Response> };
}

export interface EdgeContext {
    waitUntil(promise: Promise<unknown>): void;
}

/** The address the edge vouches for; null when the header is absent (local runs). */
function visitorAddress(request: Request): string | null {
    return request.headers.get('cf-connecting-ip');
}

export async function handleEdgeRequest(request: Request, env: EdgeEnv, ctx: EdgeContext): Promise<Response> {
    const url = new URL(request.url);

    const click = matchAffiliateClickPath(url.pathname);
    if (click) {
        // The link maps are files of this deployment: read through the
        // binding, never through the public network.
        const fetchAsset: AssetFetcher = (assetUrl, init) => env.ASSETS.fetch(new Request(assetUrl, init));

        return redirectClick({
            code: click.code,
            request,
            url,
            clientAddress: visitorAddress(request),
            waitUntil: (promise) => ctx.waitUntil(promise),
            fetchAsset,
        });
    }

    const answered = await handleFormRequest({
        request,
        url,
        clientAddress: visitorAddress(request),
        template: process.env.WEBSITE_TEMPLATE,
    });

    return answered ?? env.ASSETS.fetch(request);
}

export default { fetch: handleEdgeRequest };
