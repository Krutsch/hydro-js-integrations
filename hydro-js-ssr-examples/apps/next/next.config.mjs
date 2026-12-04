import { fileURLToPath } from "node:url";

export default {
  agentRules: false,
  experimental: { agentUpgrade: false },
  output: "export",
  serverExternalPackages: ["happy-dom", "jsdom"],
  turbopack: { root: fileURLToPath(new URL("../../", import.meta.url)) },
};
