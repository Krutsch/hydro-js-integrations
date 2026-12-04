import { App } from "fresh";
import { h } from "preact";
import { servePanelScript } from "../../shared/deno-client.ts";
import { renderPanel } from "../../shared/render.js";

const app = new App();
app.get("/panel.js", servePanelScript);

app.get("/", async (context) => {
  const markup = await renderPanel();
  const content = h(
    "main",
    null,
    h("h1", null, "Bausteine SSR"),
    h("div", { dangerouslySetInnerHTML: { __html: markup } }),
  );
  return context.render(
    h(
      "html",
      { lang: "en" },
      h(
        "head",
        null,
        h("meta", { charset: "utf-8" }),
        h("meta", {
          name: "viewport",
          content: "width=device-width, initial-scale=1",
        }),
        h("title", null, "Bausteine SSR"),
        h("script", { type: "module", src: "/panel.js" }),
      ),
      h("body", null, content),
    ),
  );
});

Deno.serve({ hostname: "127.0.0.1", port: 8001 }, app.handler());
