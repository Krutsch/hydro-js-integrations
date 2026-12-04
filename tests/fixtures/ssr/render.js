import { withServerDOM } from "hydro-js-integrations/server";

export function renderPanel(content, renderer) {
  return withServerDOM({ renderer }, async ({ document, serialize }) => {
    const { createPanel } = await import("./panel.js");
    document.body.append(createPanel(content));
    return serialize(document.body);
  });
}
