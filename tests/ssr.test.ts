import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Renderer } from "hydro-js-integrations/server";
import hydroJS from "hydro-js-integrations/vite";
import { build } from "vite";
import { it } from "vitest";
import { assertPage } from "./ssr-assertions.mjs";

const fixtures = new URL("./fixtures/ssr/", import.meta.url);
const renderers = ["happy-dom", "jsdom"] as const;
const runNode = promisify(execFile);

async function assertVite(renderer: Renderer, bundle?: string) {
  const runner = fileURLToPath(new URL("vite-runner.mjs", fixtures));
  await runNode(
    process.execPath,
    [runner, renderer, ...(bundle ? [bundle] : [])],
    {
      env: { ...process.env, NODE_ENV: bundle ? "production" : "development" },
      timeout: 10_000,
    },
  );
}

it.each(renderers)(
  "Vite serves request-specific Bausteine HTML with %s in development",
  async (renderer) => {
    await assertVite(renderer);
  },
  15_000,
);

it.each(renderers)(
  "Vite serves Bausteine HTML with %s from its production SSR bundle",
  async (renderer) => {
    const outDir = await mkdtemp(
      fileURLToPath(new URL(".vite-test-", fixtures)),
    );
    try {
      await build({
        configFile: false,
        plugins: [hydroJS({ renderer })],
        logLevel: "silent",
        build: { ssr: fileURLToPath(new URL("vite.jsx", fixtures)), outDir },
      });
      await assertVite(renderer, join(outDir, "vite.js"));
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  },
  15_000,
);

it("Vite builds the Bausteine browser entry without server DOM modules", async () => {
  const result = await build({
    configFile: false,
    plugins: [hydroJS()],
    logLevel: "silent",
    build: {
      write: false,
      rolldownOptions: {
        input: fileURLToPath(new URL("vite-client.jsx", fixtures)),
      },
    },
  });
  const chunks = (Array.isArray(result) ? result : [result])
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((entry) => entry.type === "chunk");
  assert.ok(chunks.some((chunk) => chunk.isEntry && chunk.code.length > 0));

  const modules = chunks
    .flatMap((chunk) => [
      ...Object.keys(chunk.modules),
      ...chunk.imports,
      ...chunk.dynamicImports,
    ])
    .map((id) => id.replaceAll("\\", "/"));
  assert.ok(modules.some((id) => id.includes("/node_modules/bausteine/")));
  const serverEntry = fileURLToPath(
    new URL("../dist/server.js", import.meta.url),
  ).replaceAll("\\", "/");
  for (const id of modules) {
    assert.ok(
      !id.includes(serverEntry),
      `Server entry in Vite browser bundle: ${id}`,
    );
    assert.doesNotMatch(
      id,
      /^(?:node:|hydro-js-integrations\/server$)|(?:^|\/)node_modules\/(?:happy-dom|jsdom)\//,
    );
  }
});

async function assertBuild(
  framework: string,
  renderer: Renderer,
  verify: (directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(
    fileURLToPath(new URL(`.${framework}-test-`, fixtures)),
  );

  try {
    await cp(new URL(`${framework}/`, fixtures), directory, {
      recursive: true,
    });
    const manifest = new URL(
      `../node_modules/${framework}/package.json`,
      import.meta.url,
    );
    const { bin } = JSON.parse(await readFile(manifest, "utf8"));
    const cli = fileURLToPath(new URL(bin[framework], manifest));
    await runNode(process.execPath, [cli, "build"], {
      cwd: directory,
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: "1",
        HYDRO_TEST_RENDERER: renderer,
        NEXT_TELEMETRY_DISABLED: "1",
        NODE_ENV: "production",
      },
      timeout: 45_000,
    });
    await verify(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it.each(renderers)(
  "Astro prerenders Bausteine HTML with %s and emits idle island assets",
  async (renderer) => {
    await assertBuild("astro", renderer, async (directory) => {
      const output = join(directory, "dist");
      const markup = await readFile(join(output, "index.html"), "utf8");
      const document = assertPage(markup, "Astro & Hydro", renderer);
      const island = document.querySelector('astro-island[client="idle"]');
      assert.ok(island?.querySelector("bau-ssr-panel"));

      for (const attribute of ["component-url", "renderer-url"]) {
        const source = island.getAttribute(attribute) ?? "";
        assert.match(source, /^\/_astro\/[^/]+\.js$/);
        assert.ok((await readFile(join(output, source))).length > 0);
      }
    });
  },
  50_000,
);

it.each(renderers)(
  "Next.js prerenders Bausteine HTML with %s in an App Router production build",
  async (renderer) => {
    await assertBuild("next", renderer, async (directory) => {
      const output = join(directory, "out");
      const markup = await readFile(join(output, "index.html"), "utf8");
      const document = assertPage(markup, "Next & Hydro", renderer);
      const scripts = document.querySelectorAll(
        'script[src^="/_next/static/"]',
      );
      assert.ok(scripts.length > 0);

      for (const script of scripts) {
        const source = script.getAttribute("src") ?? "";
        assert.match(source, /\.js$/);
        assert.ok((await readFile(join(output, source))).length > 0);
      }
    });
  },
  50_000,
);
