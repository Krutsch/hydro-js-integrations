import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { JSDOM } from "jsdom";
import hydroJS from "hydro-js-integrations/vite";
import { chromium } from "playwright";
import { build } from "vite";
import { afterAll, beforeAll, it } from "vitest";
import { serveChromiumEntry } from "./fixtures/ssr/chromium-server.mjs";
import { renderPanel } from "./fixtures/ssr/render.js";
import { assertPage, domRenderers, renderers } from "./ssr-assertions.mjs";

const fixtures = new URL("./fixtures/ssr/", import.meta.url);
const runNode = promisify(execFile);
let chromiumEntry: Awaited<ReturnType<typeof serveChromiumEntry>>;

beforeAll(async () => {
  chromiumEntry = await serveChromiumEntry();
});

afterAll(() => chromiumEntry?.close());

function testEnv(env: NodeJS.ProcessEnv) {
  return { ...process.env, HYDRO_CHROMIUM_ENTRY: chromiumEntry.entry, ...env };
}

function vitePlugin(renderer: string) {
  return hydroJS(
    domRenderers.includes(renderer)
      ? { renderer: renderer as "happy-dom" | "jsdom" | "linkedom" }
      : {},
  );
}

function normalizedPanel(markup: string) {
  const fragment = JSDOM.fragment(markup);
  const panel = fragment.querySelector("bau-ssr-panel");
  assert.ok(panel);
  panel.setAttribute("data-user-agent", "renderer");

  function removeFormattingWhitespace(node: Element) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 && !child.textContent?.trim()) {
        child.remove();
      } else if (child.nodeType === 1) {
        removeFormattingWhitespace(child as Element);
      }
    }
  }

  removeFormattingWhitespace(panel);
  return panel.outerHTML;
}

it("keeps the compiled Bausteine panel in sync with real Bausteine output", async () => {
  const content = "Compiled & <Bausteine>";
  const [dom, compiled] = await Promise.all([
    renderPanel(content, "happy-dom"),
    renderPanel(content, "compiler"),
  ]);
  assert.equal(normalizedPanel(compiled), normalizedPanel(dom));
});

async function assertVite(renderer: string, bundle?: string) {
  const runner = fileURLToPath(new URL("vite-runner.mjs", fixtures));
  await runNode(
    process.execPath,
    [runner, renderer, bundle ?? "", chromiumEntry.entry],
    {
      env: testEnv({ NODE_ENV: bundle ? "production" : "development" }),
      timeout: 20_000,
    },
  );
}

it.each(renderers)(
  "Vite serves request-specific Bausteine HTML with %s in development",
  async (renderer) => {
    await assertVite(renderer);
  },
  25_000,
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
        plugins: [vitePlugin(renderer)],
        logLevel: "silent",
        build: { ssr: fileURLToPath(new URL("vite.jsx", fixtures)), outDir },
      });
      await assertVite(renderer, join(outDir, "vite.js"));
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  },
  30_000,
);

it("Vite builds the Bausteine browser entry without server DOM modules", async () => {
  const result = await build({
    configFile: false,
    plugins: [hydroJS({ renderer: "linkedom" })],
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
      /^(?:node:|hydro-js-integrations\/(?:server|compiler)$)|(?:^|\/)node_modules\/(?:happy-dom|jsdom|linkedom|acorn)\//,
    );
  }
});

async function assertBuild(
  framework: string,
  renderer: string,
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
      env: testEnv({
        ASTRO_TELEMETRY_DISABLED: "1",
        HYDRO_TEST_RENDERER: renderer,
        NEXT_TELEMETRY_DISABLED: "1",
        NODE_ENV: "production",
      }),
      timeout: 60_000,
    });
    await verify(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function assertAstroHydration(output: string, markup: string) {
  const scripts = Promise.withResolvers<void>();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    await page.route("http://astro.test/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/") {
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: markup,
        });
      }
      if (!/^\/_astro\/[\w.-]+\.js$/.test(pathname)) {
        return route.fulfill({ status: 404 });
      }
      await scripts.promise;
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(join(output, pathname)),
      });
    });

    await page.goto("http://astro.test/", { waitUntil: "commit" });
    const input = page.getByRole("textbox", { name: "Draft title" });
    await input.fill("Edited before hydration");
    await input.evaluate((field: HTMLInputElement) =>
      field.setSelectionRange(2, 5),
    );
    scripts.resolve();
    await page
      .locator("astro-island:not([ssr])")
      .waitFor({ state: "attached" });

    assert.deepEqual(
      await input.evaluate((field: HTMLInputElement) => ({
        focused: field.ownerDocument.activeElement === field,
        value: field.value,
        selection: [field.selectionStart, field.selectionEnd],
      })),
      { focused: true, value: "Edited before hydration", selection: [2, 5] },
    );
    await input.fill("Edited after hydration");
    assert.equal(await input.getAttribute("data-edited"), "");
  } finally {
    scripts.resolve();
    await browser.close();
  }
}

it.each(renderers)(
  "Astro prerenders Bausteine HTML with %s",
  async (renderer) => {
    await assertBuild("astro", renderer, async (directory) => {
      const output = join(directory, "dist");
      const markup = await readFile(join(output, "index.html"), "utf8");
      const document = assertPage(markup, "Astro & Hydro", renderer);
      assert.equal(
        document.querySelector("[data-compiled-shell]")?.textContent,
        "Static & compiled",
      );
      assert.equal(
        document.querySelector("[data-dom-caption]")?.textContent,
        "DOM fallback",
      );
      const islands = document.querySelectorAll("astro-island");
      if (!domRenderers.includes(renderer)) {
        assert.equal(islands.length, 0);
        return;
      }

      // Only the local DOM renderers can render a Hydro client island.
      assert.equal(islands.length, 1);
      const island = document.querySelector('astro-island[client="idle"]');
      assert.ok(island?.querySelector("bau-ssr-panel"));
      for (const attribute of ["component-url", "renderer-url"]) {
        const source = island.getAttribute(attribute) ?? "";
        assert.match(source, /^\/_astro\/[^/]+\.js$/);
        assert.ok((await readFile(join(output, source))).length > 0);
      }
      if (renderer === "happy-dom") await assertAstroHydration(output, markup);
    });
  },
  65_000,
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
  65_000,
);
