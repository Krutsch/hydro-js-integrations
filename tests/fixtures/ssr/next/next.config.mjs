import { fileURLToPath } from "node:url";

export default {
  output: "export",
  serverExternalPackages: ["happy-dom", "jsdom"],
  turbopack: { root: fileURLToPath(new URL("../../../../", import.meta.url)) },
};
