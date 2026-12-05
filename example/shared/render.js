import { withServerDOM } from "hydro-js-integrations/server";

export function renderPanel() {
  return withServerDOM({}, async ({ document, serialize }) => {
    const { createPanel } = await import("./panel.js");
    document.body.append(createPanel());
    return serialize(document.body);
  });
}
