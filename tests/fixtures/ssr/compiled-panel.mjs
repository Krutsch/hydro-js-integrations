import { h } from "hydro-js";

// Compiled shells cannot run custom elements, so this mirrors the markup
// Bausteine produces for panel.js on the server, including its upgrade markers.
function Panel({ content }) {
  return h(
    "bau-ssr-panel",
    {
      "data-user-agent": "hydro-js-integrations/compiler",
      "data-hydro-root": "",
    },
    h(
      "details",
      null,
      h("summary", null, "Review notes"),
      h(
        "label",
        { hidden: true },
        h("span", null, "Filter notes"),
        h("input", {
          type: "search",
          autocorrect: "off",
          autocapitalize: "none",
          spellcheck: false,
        }),
      ),
      h("p", { role: "status" }, "Showing 2 of 2"),
      h(
        "slot",
        { name: "body", "data-hydro-slot-assigned": "" },
        h("p", { slot: "body", "data-slot": "body" }, content),
        h(
          "p",
          { slot: "body", "data-slot": "body" },
          "Review the deployment checklist.",
        ),
      ),
    ),
  );
}

export function Page({ content }) {
  return h("main", null, h("h1", null, "Bausteine SSR"), h(Panel, { content }));
}

export { Panel };
