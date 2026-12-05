import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { compileSSR } from "hydro-js-integrations/compiler";
import { build } from "vite";

const fixtures = new URL("./", import.meta.url);
const output = new URL("generated/", fixtures);

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const filename = "compiled-panel.mjs";
const source = await readFile(new URL(filename, fixtures), "utf8");
await writeFile(
  new URL("panel.server.mjs", output),
  compileSSR(source, { entries: ["Panel", "Page"], filename }),
);

await build({
  configFile: false,
  logLevel: "warn",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: fileURLToPath(new URL("chromium/", output)),
    minify: false,
    lib: {
      entry: fileURLToPath(new URL("chromium-entry.js", fixtures)),
      formats: ["es"],
      fileName: () => "entry.js",
    },
  },
});
