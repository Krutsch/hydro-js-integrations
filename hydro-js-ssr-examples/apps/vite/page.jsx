import { withServerDOM } from "hydro-js-integrations/server";

export function renderPage() {
  return withServerDOM({}, async ({ document, serializeRoot }) => {
    const { createPanel } = await import("../../shared/panel.js");
    document.title = "Bausteine SSR";
    document.head.append(
      <meta name="viewport" content="width=device-width, initial-scale=1" />,
      <script type="module" src="/shared/client.js" />,
    );
    document.body.append(
      <main>
        <h1>Bausteine SSR</h1>
        {createPanel()}
      </main>,
    );
    return `<!doctype html><html lang="en">${serializeRoot()}</html>`;
  });
}
