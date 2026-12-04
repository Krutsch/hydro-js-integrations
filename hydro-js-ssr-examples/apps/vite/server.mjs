import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import hydroJS from "hydro-js-integrations/vite";
import { createServer as createVite } from "vite";

const vite = await createVite({
  root: fileURLToPath(new URL("../../", import.meta.url)),
  configFile: false,
  appType: "custom",
  plugins: [hydroJS()],
  server: { middlewareMode: true, hmr: false, watch: null },
});

const server = createServer(async (request, response) => {
  if (request.method !== "GET" || request.url !== "/") {
    vite.middlewares(request, response, () => response.writeHead(404).end());
    return;
  }

  try {
    const { renderPage } = await vite.ssrLoadModule("/apps/vite/page.jsx");
    const markup = await renderPage();
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(markup);
  } catch (error) {
    vite.ssrFixStacktrace(error);
    console.error(error);
    response.writeHead(500).end("SSR failed");
  }
});

const port = Number(process.env.PORT ?? 5173);
server.listen(port, "127.0.0.1", () => {
  console.log(`Vite SSR: http://127.0.0.1:${server.address().port}/`);
});
