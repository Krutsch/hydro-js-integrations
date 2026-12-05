import { reactive as signal } from "hydro-js";
import { withServerDOM } from "hydro-js-integrations/server";
import { Page as CompiledPage } from "./compiled-panel.mjs?hydro-ssr=Page";
import { closeChromiumRenderers, renderChromium } from "./render.js";

export { closeChromiumRenderers };

export async function renderPage(content, renderer, chromiumEntry) {
  if (renderer === "compiler") {
    const body = await CompiledPage({ content });
    return `<!doctype html><html lang="en"><head><title>Bausteine SSR</title></head><body>${body}</body></html>`;
  }
  if (renderer === "chromium") {
    return `<!doctype html><html lang="en">${await renderChromium(content, true, chromiumEntry)}</html>`;
  }
  return withServerDOM({}, async ({ document, serializeRoot }) => {
    const { createPanel } = await import("./panel.js");
    const heading = signal("Bausteine SSR");
    document.body.append(
      <main>
        <h1>{heading}</h1>
        {createPanel(content)}
      </main>,
    );
    return `<!doctype html><html lang="en">${serializeRoot()}</html>`;
  });
}
