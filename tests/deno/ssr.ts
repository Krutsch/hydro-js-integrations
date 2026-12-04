import { App } from "fresh";
import { Hono } from "hono";
import { h } from "preact";
import type { Renderer } from "../../dist/server.d.ts";
import { renderPanel } from "../fixtures/ssr/render.js";
import { assertRequests } from "../ssr-assertions.mjs";

export function testSSR(renderer: Renderer) {
  Deno.test(`Deno/Hono serves request-specific Bausteine HTML with ${renderer}`, async () => {
    const app = new Hono();
    app.get("/", async (context) => {
      const markup = await renderPanel(
        context.req.query("content") ?? "",
        renderer,
      );
      return context.html(`<!doctype html><html lang="en"><body>
        <main><h1>Bausteine SSR</h1>${markup}</main>
      </body></html>`);
    });
    await assertRequests((path: string) => app.request(path), renderer);
  });

  Deno.test(`Fresh serves request-specific Bausteine HTML with ${renderer}`, async () => {
    const app = new App();
    app.get("/", async (context) => {
      const markup = await renderPanel(
        context.url.searchParams.get("content") ?? "",
        renderer,
      );
      return context.render(
        h(
          "main",
          null,
          h("h1", null, "Bausteine SSR"),
          h("div", { dangerouslySetInnerHTML: { __html: markup } }),
        ),
      );
    });
    const handle = app.handler();
    await assertRequests(
      (path: string) => handle(new Request(`http://localhost${path}`)),
      renderer,
    );
  });
}
