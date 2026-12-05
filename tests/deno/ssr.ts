import { chromiumEnv } from "./sanitize-process-env.ts";
import { App } from "fresh";
import { Hono } from "hono";
import { h } from "preact";
import type { Renderer } from "../../dist/server.d.ts";
import { serveChromiumEntry } from "../fixtures/ssr/chromium-server.mjs";
import { closeChromiumRenderer, renderPanel } from "../fixtures/ssr/render.js";
import { assertRequests } from "../ssr-assertions.mjs";

type TestRenderer = Renderer | "compiler" | "chromium";

async function useRenderer(renderer: TestRenderer) {
  const executablePath = Deno.args[0];
  if (renderer === "chromium" && !executablePath) {
    throw new Error("A Chromium executable path is required");
  }
  const server = renderer === "chromium" ? await serveChromiumEntry() : null;
  return {
    entry: server?.entry,
    launchOptions: executablePath
      ? { executablePath, env: chromiumEnv }
      : undefined,
    async [Symbol.asyncDispose]() {
      try {
        if (server) await closeChromiumRenderer(server.entry);
      } finally {
        await server?.close();
      }
    },
  };
}

export function testSSR(renderer: TestRenderer) {
  Deno.test(
    `Deno/Hono serves request-specific Bausteine HTML with ${renderer}`,
    async () => {
      const rendererSession = await useRenderer(renderer);
      await using _ = rendererSession;
      const app = new Hono();
      app.get("/", async (context) => {
        const markup = await renderPanel(
          context.req.query("content") ?? "",
          renderer,
          rendererSession.entry,
          rendererSession.launchOptions,
        );
        return context.html(`<!doctype html><html lang="en"><body>
        <main><h1>Bausteine SSR</h1>${markup}</main>
      </body></html>`);
      });
      await assertRequests((path: string) => app.request(path), renderer);
    },
  );

  Deno.test(
    `Fresh serves request-specific Bausteine HTML with ${renderer}`,
    async () => {
      const rendererSession = await useRenderer(renderer);
      await using _ = rendererSession;
      const app = new App();
      app.get("/", async (context) => {
        const markup = await renderPanel(
          context.url.searchParams.get("content") ?? "",
          renderer,
          rendererSession.entry,
          rendererSession.launchOptions,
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
    },
  );
}
