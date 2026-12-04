import { render } from "hydro-js";
import { createPanel, registerPanel } from "./panel.js";

if (document.querySelector("bau-ssr-panel")) {
  registerPanel();
} else {
  render(<main>{createPanel("Browser & Hydro")}</main>, document.body);
}
