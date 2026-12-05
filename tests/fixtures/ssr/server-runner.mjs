import { createServerRenderer } from "hydro-js-integrations/server";

const [, , renderer, content, chromiumEntry] = process.argv;

async function createRenderer() {
  if (renderer === "chromium") {
    if (!chromiumEntry) throw new Error("A Chromium entry URL is required");
    return createServerRenderer({
      renderer,
      rendererOptions: { entry: chromiumEntry },
    });
  }
  if (renderer === "compiler") {
    const { Page } = await import("./generated/panel.server.mjs");
    const server = await createServerRenderer({ renderer, render: Page });
    return {
      async render(input) {
        const body = await server.render(input);
        return `<head><title>Bausteine SSR</title></head><body>${body}</body>`;
      },
      close: server.close,
    };
  }
  return createServerRenderer({
    renderer,
    async render({ content }, { document, library }) {
      const { createPanel } = await import("./panel.js");
      document.title = "Bausteine SSR";
      document.body.append(
        library.h(
          "main",
          null,
          library.h("h1", null, document.title),
          createPanel(content),
        ),
      );
    },
  });
}

const server = await createRenderer();
try {
  const contents = await server.render({ content, shell: true });
  process.stdout.write(`<!doctype html><html lang="en">${contents}</html>`);
} finally {
  await server.close();
}
