import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const root = new URL("generated/chromium/", import.meta.url);

export async function serveChromiumEntry() {
  const server = createServer(async (request, response) => {
    const file = new URL(
      `.${new URL(request.url ?? "/", "http://localhost").pathname}`,
      root,
    );
    try {
      if (!file.href.startsWith(root.href)) throw new Error("Outside root");
      const body = await readFile(file);
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    entry: `http://127.0.0.1:${server.address().port}/entry.js`,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
