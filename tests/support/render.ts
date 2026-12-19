/**
 * Renders a theme's real component to HTML, through Vite and the Astro
 * container: what is asserted on is what a visitor receives, not the
 * source of the component.
 */
import { createServer, type ViteDevServer } from 'vite';
import { getViteConfig } from 'astro/config';

export interface PageContext {
    url: string;
    locale: string;
}

export interface Renderer {
    /** One page holding these blocks, in order, as one request would render them. */
    blocks(theme: string, blocks: Array<{ component: string; block: unknown }>, page: PageContext): Promise<string>;
    close(): Promise<void>;
}

export async function createRenderer(): Promise<Renderer> {
    const config = await getViteConfig(
        { server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'error' } as never,
        { configFile: false, logLevel: 'error' } as never,
    )({ mode: 'development', command: 'serve' });
    const server: ViteDevServer = await createServer(config as never);
    const { experimental_AstroContainer: Container } = await server.ssrLoadModule('astro/container');

    return {
        async blocks(theme, blocks, page) {
            const container = await Container.create();
            // One object for the whole page: what a theme numbers per page is counted on it.
            const locals = { locale: page.locale, wording: null };
            let html = '';
            for (const { component, block } of blocks) {
                const module = await server.ssrLoadModule(`/src/themes/${theme}/blocks/${component}.astro`);
                html += await container.renderToString(module.default, { props: { block }, locals, request: new Request(page.url), partial: true });
            }
            // Development-only attributes, absent from a build.
            return html.replace(/ data-astro-source-(?:file|loc)="[^"]*"/g, '');
        },
        close: () => server.close(),
    };
}
