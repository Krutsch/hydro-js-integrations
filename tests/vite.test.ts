import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { createServer, version } from "vite";
import hydroJS from "../src/vite";

const JSX_TOKEN = "/*Add JSX*/;";

function transform(
  plugin: ReturnType<typeof hydroJS>,
  code: string,
  options?: { ssr?: boolean },
): Promise<{ code: string; map: unknown } | undefined> {
  return plugin.transform(code, "component.tsx", options) as Promise<
    { code: string; map: unknown } | undefined
  >;
}

describe("vite integration", () => {
  it("compiles explicit server imports without changing the normal DOM or client path", async () => {
    const plugin = hydroJS();
    const code = `${JSX_TOKEN}\nexport function Card({ title }) { return h("h2", null, title); }`;
    const id = "/src/card.tsx?hydro-ssr=Card";
    const compiled = await plugin.transform(code, id, { ssr: true });
    expect(compiled?.code).not.toContain("getLibrary");
    expect(compiled?.map).toMatchObject({ sourcesContent: [code] });
    const { Card } = await import(
      `data:text/javascript,${encodeURIComponent(compiled!.code)}`
    );
    expect(Card({ title: "A < B" })).toBe("<h2>A &lt; B</h2>");
    const dom = await transform(plugin, code, { ssr: true });
    expect(dom?.code).toContain("await getLibrary()");
    expect((await transform(plugin, code))?.code).toContain(
      'import { h } from "hydro-js";',
    );
    await expect(plugin.transform(code, id)).rejects.toThrow(/server-only/);
    await expect(
      plugin.transform(
        code.replace("export function", "function"),
        `${id}&fallback=dom`,
        { ssr: true },
      ),
    ).rejects.toThrow(/not an exported component/);
    await expect(
      plugin.transform(
        `${JSX_TOKEN}\nimport "./setup.js";\nfunction Card() { return h("h2", null); }\nexport const Other = () => h("p", null);`,
        `${id}&fallback=dom`,
        { ssr: true },
      ),
    ).rejects.toThrow(/Card is not an exported component/);
  });

  it("loads a compiled TSX module through Vite's real SSR pipeline", async () => {
    const server = await createServer({
      root: new URL("../", import.meta.url).pathname,
      configFile: false,
      plugins: [
        hydroJS({ dataHelpers: { "./compiled-data.mjs": ["formatTitle"] } }),
      ],
      logLevel: "silent",
      server: { middlewareMode: true, hmr: false, watch: null },
    });
    try {
      const { Title } = await server.ssrLoadModule(
        "/tests/fixtures/ssr/compiled-title.tsx?hydro-ssr=Title",
      );
      expect(Title({ title: " A & B " })).toBe(
        '<h1 data-compiled=""><span data-count="2"><em>A &amp; B</em> &lt;tail&gt;</span></h1>',
      );
      expect(Reflect.has(globalThis, "document")).toBe(false);
      const domPath =
        "/tests/fixtures/ssr/compiled-dom-title.tsx?hydro-ssr=Title";
      await expect(server.ssrLoadModule(domPath)).rejects.toThrow(
        /unsupported data expression/,
      );
      const fallback = await server.ssrLoadModule(`${domPath}&fallback=dom`);
      expect(Reflect.has(globalThis, "document")).toBe(false);
      const markup = await Promise.all([
        fallback.Title({ title: "First & second" }),
        fallback.Title({ title: "Other" }),
      ]);
      expect(markup).toEqual([
        '<h2 data-dom="">First &amp; second</h2>',
        '<h2 data-dom="">Other</h2>',
      ]);
      expect(Reflect.has(globalThis, "document")).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("passes Hydro intrinsics to h-first DOM fallback exports", async () => {
    const id = "/hydro-fallback-test.mjs";
    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, hmr: false, watch: null },
      plugins: [
        {
          name: "hydro-fallback-test",
          resolveId(source) {
            if (source === id || source.startsWith(`${id}?`)) return source;
          },
          load(source) {
            if (source !== id && !source.startsWith(`${id}?`)) return;
            return `
              function Card(h, { title }) {
                return h("h2", null, title.toUpperCase());
              }
              export { Card as default };
              export function Shadow(h, template, { title }) {
                return h("test-card", null,
                  template({ shadowrootmode: "open" }, h("h2", null, title.toUpperCase())),
                );
              }
            `;
          },
        },
        hydroJS(),
      ],
    });
    try {
      const { default: Card, Shadow } = await server.ssrLoadModule(
        `${id}?hydro-ssr=default,Shadow&fallback=dom`,
      );
      expect(await Card({ title: "A & b" })).toBe("<h2>A &amp; B</h2>");
      expect(await Shadow({ title: "A & b" })).toBe(
        '<test-card><template shadowrootmode="open"><h2>A &amp; B</h2></template></test-card>',
      );
    } finally {
      await server.close();
    }
  });

  it("configures the JSX runtime for the installed Vite major", () => {
    const config = hydroJS().config();

    if (Number(version.split(".")[0]) >= 8) {
      expect(config).toEqual({
        oxc: {
          jsx: {
            runtime: "classic",
            pragma: "h",
            pragmaFrag: "h",
            development: false,
          },
          jsxInject: "/*Add JSX*/",
        },
      });
    } else {
      expect(config).toEqual({
        esbuild: {
          jsxFactory: "h",
          jsxFragment: "h",
          jsxDev: false,
          jsxInject: "/*Add JSX*/",
        },
      });
    }
  });

  it("replaces the injected token with a client-side hydro-js import", async () => {
    const output = await transform(
      hydroJS(),
      `${JSX_TOKEN}\nexport const view = <div />;`,
    );

    expect(output?.code).toContain('import { h } from "hydro-js";');
    expect(output?.code).not.toContain(JSX_TOKEN);
    expect(output?.map).toBeTruthy();
  });

  it("reuses the explicit client-side Hydro factory in lowered JSX", async () => {
    const source = `import { h, reactive } from "hydro-js";
export const view = h("div", null, reactive("Client"));`;
    const output = await transform(hydroJS(), `${JSX_TOKEN}\n${source}`);

    expect(output?.code.trim()).toBe(source);
    expect(() =>
      parse(output!.code, { ecmaVersion: "latest", sourceType: "module" }),
    ).not.toThrow();
  });

  it("replaces the injected token with an SSR getLibrary import", async () => {
    const output = await transform(
      hydroJS(),
      `${JSX_TOKEN}\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain(
      'import { getLibrary } from "hydro-js-integrations/server";',
    );
    expect(output?.code).toContain("const { h } = await getLibrary();");
    expect(output?.code).not.toContain(JSX_TOKEN);
  });

  it("loads static hydro-js imports after initializing the SSR DOM", async () => {
    const output = await transform(
      hydroJS(),
      `${JSX_TOKEN}\nimport { reactive as signal } from "hydro-js";\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).not.toContain('from "hydro-js"');
    expect(output?.code).toContain(
      "const { h, reactive: signal } = await getLibrary();",
    );
  });

  it("rewrites SSR imports through the built package entry point", async () => {
    const { default: builtHydroJS } = await import("../dist/vite.js");
    const output = await transform(
      builtHydroJS(),
      `${JSX_TOKEN}\nimport { reactive as signal } from "hydro-js";\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).not.toContain('from "hydro-js"');
    expect(output?.code).toContain(
      "const { h, reactive: signal } = await getLibrary();",
    );
  });

  it("does not duplicate an explicit h import in SSR output", async () => {
    const output = await transform(
      hydroJS(),
      `${JSX_TOKEN}\nimport { h, reactive } from "hydro-js";\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain(
      "const { h, reactive } = await getLibrary();",
    );
    expect(output?.code).not.toContain("const { h, h,");
  });

  it("sets the configured renderer before SSR imports hydro-js", async () => {
    const output = await transform(
      hydroJS({ renderer: "jsdom" }),
      `${JSX_TOKEN}\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain(
      'import { getLibrary, setRenderer } from "hydro-js-integrations/server";',
    );
    expect(output?.code).toContain(
      'setRenderer("jsdom");const { h } = await getLibrary();',
    );
  });

  it("augments an existing server integration import instead of duplicating it", async () => {
    const output = await transform(
      hydroJS({ renderer: "happy-dom" }),
      `${JSX_TOKEN}\nimport { renderToString } from "hydro-js-integrations/server";\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain(
      'import { renderToString, getLibrary, setRenderer } from "hydro-js-integrations/server";',
    );
    expect(output?.code).toContain(
      'setRenderer("happy-dom");const { h } = await getLibrary();',
    );
    expect(output?.code).not.toMatch(
      /import \{ getLibrary, setRenderer \} from "hydro-js-integrations\/server"/,
    );
  });

  it("preserves and calls aliases from existing server imports", async () => {
    const output = await transform(
      hydroJS({ renderer: "jsdom" }),
      `${JSX_TOKEN}\nimport { getLibrary as loadHydro, setRenderer as chooseRenderer } from "hydro-js-integrations/server";\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain(
      "getLibrary as loadHydro, setRenderer as chooseRenderer",
    );
    expect(output?.code).toContain(
      'chooseRenderer("jsdom");const { h } = await loadHydro();',
    );
  });

  it("merges multiple existing server integration imports", async () => {
    const output = await transform(
      hydroJS({ renderer: "jsdom" }),
      `${JSX_TOKEN}\nimport { renderToString } from "hydro-js-integrations/server";\nimport { getLibrary } from "hydro-js-integrations/server";\nexport const view = <div />;`,
      { ssr: true },
    );

    expect(
      output?.code.match(/from "hydro-js-integrations\/server"/g),
    ).toHaveLength(1);
    expect(output?.code).toContain("renderToString, getLibrary, setRenderer");
  });

  it("transforms when another plugin prepends code before the JSX token", async () => {
    const output = await transform(
      hydroJS(),
      `import "./setup";\n${JSX_TOKEN}\nexport const view = <div />;`,
    );

    expect(output?.code).toContain('import { h } from "hydro-js";');
    expect(output?.code).not.toContain(JSX_TOKEN);
  });

  it("handles multiline imports and comments", async () => {
    const output = await transform(
      hydroJS(),
      `${JSX_TOKEN}
import /* leading */ {
  reactive as signal, // inline
  h,
} from "hydro-js";
export const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain(
      "const { h, reactive: signal } = await getLibrary();",
    );
    expect(output?.code).not.toContain('from "hydro-js"');
  });

  it("rejects unsupported runtime hydro-js import forms", async () => {
    await expect(
      transform(
        hydroJS(),
        `${JSX_TOKEN}
import * as hydro from "hydro-js";
export const view = <div />;`,
        { ssr: true },
      ),
    ).rejects.toThrow("namespace hydro-js import");
  });

  it("preserves type-only hydro-js imports", async () => {
    const output = await transform(
      hydroJS(),
      `${JSX_TOKEN}
import type { SomeType } from "hydro-js";
export const view = <div />;`,
      { ssr: true },
    );

    expect(output?.code).toContain('import { type SomeType } from "hydro-js";');
    expect(output?.code).toContain("const { h } = await getLibrary();");
  });
});
