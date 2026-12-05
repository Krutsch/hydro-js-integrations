import { Hono } from "hono";
import { servePanelScript } from "../../shared/deno-client.ts";
import { renderPanel } from "../../shared/render.js";

const app = new Hono();
app.get("/panel.js", servePanelScript);

app.get("/", async (context) => {
  const markup = await renderPanel();
  return context.html(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Bausteine SSR</title>
        <script type="module" src="/panel.js"></script>
      </head>
      <body><main><h1>Bausteine SSR</h1>${markup}</main></body>
    </html>`);
});

Deno.serve({ hostname: "127.0.0.1", port: 8000 }, app.fetch);
