import { pathToFileURL } from "node:url";
import { assertViteResponses } from "../../ssr-assertions.mjs";

const [, , renderer, bundle] = process.argv;

if (bundle) {
  const { renderPage } = await import(pathToFileURL(bundle).href);
  await assertViteResponses(renderPage, renderer);
} else {
  const { default: hydroJS } = await import("hydro-js-integrations/vite");
  const { createServer } = await import("vite");
  const vite = await createServer({
    configFile: false,
    plugins: [hydroJS({ renderer })],
    server: { middlewareMode: true, hmr: false, watch: null },
  });

  try {
    const { renderPage } = await vite.ssrLoadModule(
      "/tests/fixtures/ssr/vite.jsx",
    );
    await assertViteResponses(renderPage, renderer);
  } finally {
    await vite.close();
  }
}
