import { fileURLToPath } from "node:url";

export default {
  output: "export",
  serverExternalPackages: ["happy-dom", "jsdom", "linkedom"],
  turbopack: { root: fileURLToPath(new URL("../../../../", import.meta.url)) },
};
