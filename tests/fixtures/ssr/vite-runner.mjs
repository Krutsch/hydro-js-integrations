import { pathToFileURL } from "node:url";
import { assertViteResponses, domRenderers } from "../../ssr-assertions.mjs";

const [, , renderer, bundle, chromiumEntry] = process.argv;
let closeChromiumRenderers = async () => {};

try {
  if (bundle) {
    const module = await import(pathToFileURL(bundle).href);
    closeChromiumRenderers = module.closeChromiumRenderers;
    const { renderPage } = module;
    await assertViteResponses(renderPage, renderer, chromiumEntry);
  } else {
    const { default: hydroJS } = await import("hydro-js-integrations/vite");
    const { createServer } = await import("vite");
    const vite = await createServer({
      configFile: false,
      plugins: [hydroJS(domRenderers.includes(renderer) ? { renderer } : {})],
      server: { middlewareMode: true, hmr: false, watch: null },
    });

    try {
      const module = await vite.ssrLoadModule("/tests/fixtures/ssr/vite.jsx");
      closeChromiumRenderers = module.closeChromiumRenderers;
      await assertViteResponses(module.renderPage, renderer, chromiumEntry);
    } finally {
      await vite.close();
    }
  }
} finally {
  await closeChromiumRenderers();
}
