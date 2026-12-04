import { reactive as signal } from "hydro-js";
import { withServerDOM } from "hydro-js-integrations/server";

export function renderPage(content) {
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
