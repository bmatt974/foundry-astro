/**
 * The few answers of the CMS a public build needs: one website per
 * theme (`<theme>.built.test`), each with one page carrying both forms.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { TOKEN, WORDING } from './posted-form.ts';

const SUFFIX = '.built.test';
export const hostnameOf = (theme: string): string => `${theme}${SUFFIX}`;

const website = (hostname: string, template: string | null): unknown => ({
    website: {
        id: 1, slug: 'site', hostname, name: 'Rome Billets', template, fingerprint_preset: null, theme_config: {},
        byline: { show: false, link_author: false, nofollow: false },
        author_bio: { show: false, page_types: null, link_to_profile: false, nofollow: false },
        outbound_links: { mode: 'minimal', rel: 'sponsored' },
    },
    locales: [{ locale: 'fr', is_default: true, enabled: true, hostname, deploy_provider: null, path_prefix: '/fr', base_url: `https://${hostname}`, site_name: null, meta_title: null, meta_description: null, wording: null }],
    default_locale: 'fr',
    experiments: { posture: 'whitehat', jsonld_level: 'article_only', jsonld_types: ['Article'], link_proxy_path: 'go' },
    team: [], primary_author: null, injections: [],
});

const PAGE = {
    id: 11, website_id: 1, page_type: 'contact', template: null, is_indexable: true, seo_tier: null, cover_image: null, position: 0,
    published_at: '2026-12-01T00:00:00Z', updated_at: null, seo: null, settings: null,
    translation: { locale: 'fr', slug: 'contact', eyebrow: null, title: 'Contact', subtitle: null, intro: 'Une question ?', body: null, conclusion: null, highlights: null, snippet: 'x', meta_title: 'Contact', meta_description: 'Nous contacter', published_at: null },
    blocks: [
        { id: 7, block_type: 'contact_form', position: 1, settings: {}, content: { title: 'Nous écrire', intro: 'Laissez une adresse.', action: '/send-message', token: TOKEN, honeypot: 'fq_a7', subjects: ['general', 'report_content', 'my_data'], limits: { name: 120, email: 254, message: 5000 } } },
        { id: 8, block_type: 'newsletter_signup', position: 2, settings: {}, content: { title: 'La lettre', intro: 'Recevez les nouvelles.', partner_label: 'Je veux les offres.', legal: 'Un lien confirme.', action: '/list-signup', token: TOKEN, honeypot: 'kx_2b', wording: WORDING, limits: { email: 254 } } },
    ],
    sourceable: null, structured_data: [], nav: { parent: null, breadcrumb: [], children: [], siblings: [] }, authors: [], available_locales: [{ locale: 'fr', slug: 'contact' }], injections: [],
};

export async function startCms(): Promise<{ apiUrl: string; close(): void }> {
    const server = http.createServer((request, response) => {
        const url = new URL(request.url!, 'http://cms');
        const path = url.pathname.replace('/api/v1', '');
        const send = (status: number, data: unknown): void => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(data));
        };
        if (path === '/resolve') {
            const hostname = url.searchParams.get('host')!;
            return hostname.endsWith(SUFFIX) ? send(200, { data: website(hostname, hostname.slice(0, -SUFFIX.length)) }) : send(404, {});
        }
        const resource = /^\/websites\/[^/]+\/(.*)$/.exec(path)?.[1];
        if (resource === 'sitemap-urls') {
            return send(200, { data: { urls: [{ path: '/fr/contact', kind: 'page', locale: 'fr', ref: 'page:11', indexable: true }], meta: { page: 1, per_page: 1, total: 1, last_page: 1 } } });
        }
        if (resource === 'fr/pages/contact') {
            return send(200, { data: PAGE });
        }
        return resource?.includes('/menus/') || resource?.startsWith('fr/pages') ? send(200, { data: [] }) : send(404, {});
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });

    return {
        apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`,
        close: () => { server.close(); server.closeAllConnections(); },
    };
}
