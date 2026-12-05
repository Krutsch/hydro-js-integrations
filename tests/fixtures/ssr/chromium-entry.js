import { h, setGlobalSchedule } from "hydro-js";
import { createPanel } from "./panel.js";

export default function render({ content, shell }) {
  setGlobalSchedule(false);
  const panel = createPanel(content);
  if (!shell) {
    document.body.append(panel);
    return;
  }
  document.title = "Bausteine SSR";
  document.body.append(h("main", null, h("h1", null, document.title), panel));
}
