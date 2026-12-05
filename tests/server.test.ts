import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { serveChromiumEntry } from "./fixtures/ssr/chromium-server.mjs";
import { assertPage, renderers } from "./ssr-assertions.mjs";

const { version }: { version: string } = JSON.parse(
  readFileSync(findPackageJSON("hydro-js", import.meta.url)!, "utf8"),
);
const [major, minor] = version.split(".").map(Number);
const supportsLinkeDOM = major > 2 || (major === 2 && minor >= 1);

function clearDomGlobals() {
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
}

async function loadServer() {
  vi.resetModules();
  clearDomGlobals();
  return import("../src/server");
}

afterEach(() => {
  clearDomGlobals();
});

describe("server integration", () => {
  it("initializes jsdom by default and serializes element contents", async () => {
    const server = await loadServer();
    const hydro = await server.getLibrary();

    expect(server.getRenderer()).toBe("jsdom");
    expect(hydro.html`Hello`).toBeInstanceOf(window.Text);
    expect(window.navigator.userAgent).toContain("jsdom");

    const node = document.createElement("article");
    node.innerHTML = "<h1>Hydro</h1>";

    expect(server.renderToString(node)).toBe("<h1>Hydro</h1>");
  });

  it("serializes document root contents", async () => {
    const server = await loadServer();
    await server.getLibrary();

    document.head.innerHTML = "<title>Hydro</title>";
    document.body.innerHTML = '<main id="app">Ready</main>';

    expect(server.renderRootToString()).toBe(
      '<head><title>Hydro</title></head><body><main id="app">Ready</main></body>',
    );
  });

  describe("createServerRenderer", () => {
    let chromiumEntry: Awaited<ReturnType<typeof serveChromiumEntry>>;
    beforeAll(async () => {
      chromiumEntry = await serveChromiumEntry();
    });
    afterAll(() => chromiumEntry?.close());

    it.each(renderers)(
      "serializes a Bausteine panel after projection with %s",
      async (renderer) => {
        const runner = fileURLToPath(
          new URL("./fixtures/ssr/server-runner.mjs", import.meta.url),
        );
        const content = "Discuss the release notes.";
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [runner, renderer, content, chromiumEntry.entry],
          { timeout: 15_000 },
        );
        assertPage(stdout, content, renderer);
      },
      20_000,
    );
  });

  it("keeps the current DOM across repeated getLibrary calls", async () => {
    const server = await loadServer();
    await server.getLibrary();

    document.body.innerHTML = '<main id="app">Ready</main>';
    await server.getLibrary();

    expect(document.querySelector("#app")?.textContent).toBe("Ready");
    expect(server.renderRootToString()).toBe(
      '<head></head><body><main id="app">Ready</main></body>',
    );
  });

  it("passes jsdom options through and keeps serialization contract consistent", async () => {
    const server = await loadServer();

    await server.getLibrary([
      '<!doctype html><html><head><title>JSDOM</title></head><body><main id="app">SSR</main></body></html>',
      { url: "https://example.test/page" },
    ]);

    expect(server.getRenderer()).toBe("jsdom");
    expect(window.location.href).toBe("https://example.test/page");
    expect(window.navigator.userAgent).toContain("jsdom");

    const node = document.createElement("section");
    node.innerHTML = "<p>Only children</p>";

    expect(server.renderToString(node)).toBe("<p>Only children</p>");
    expect(server.renderRootToString()).toBe(
      '<head><title>JSDOM</title></head><body><main id="app">SSR</main></body>',
    );
  });

  it("escapes text when serializing with jsdom", async () => {
    const server = await loadServer();
    server.setRenderer("jsdom");
    await server.getLibrary();

    const node = document.createElement("p");
    node.append(document.createTextNode("<script>&"));

    expect(server.renderToString(node)).toBe("&lt;script&gt;&amp;");
  });

  it("includes opted-in shadow roots and excludes private roots", async () => {
    const { createServerRenderer } = await loadServer();
    const renderer = await createServerRenderer({
      renderer: "happy-dom",
      requireSerializableShadowRoots: true,
      render(_input, { document }) {
        const host = document.createElement("test-host");
        host
          .attachShadow({ mode: "open", serializable: true })
          .append("Shadow content");
        const privateHost = document.createElement("test-private");
        privateHost.attachShadow({ mode: "open" }).append("Private content");
        document.body.append(host, privateHost);
      },
    });

    const html = await renderer.render(undefined);
    expect(html).toMatch(
      /<test-host><template shadowrootmode="open"[^>]*>Shadow content<\/template><\/test-host>/,
    );
    expect(html).not.toContain("Private content");
    await renderer.close();
  });

  it("rejects the default renderer when serializable shadow roots are required", async () => {
    const { withServerDOM } = await loadServer();
    await expect(
      withServerDOM({ requireSerializableShadowRoots: true }, vi.fn()),
    ).rejects.toThrow("jsdom renderer cannot serialize native shadow roots");
  });

  it.each(["jsdom", "linkedom"] as const)(
    "rejects %s when serializable shadow roots are required",
    async (renderer) => {
      const { createServerRenderer, withServerDOM } = await loadServer();
      await expect(
        createServerRenderer({
          renderer,
          requireSerializableShadowRoots: true,
          render: vi.fn(),
        }),
      ).rejects.toThrow(
        `${renderer} renderer cannot serialize native shadow roots`,
      );
      await expect(
        withServerDOM(
          { renderer: "happy-dom", requireSerializableShadowRoots: true },
          ({ serializeRoot }) => serializeRoot(),
        ),
      ).resolves.toBe("<head></head><body></body>");
    },
  );

  it("renders and resets a LinkeDOM session", async () => {
    if (!supportsLinkeDOM) {
      throw new Error(
        `LinkeDOM requires hydro-js 2.1.0 or later (found ${version}). Run npm ci from the repository root.`,
      );
    }
    const runner = fileURLToPath(
      new URL("./fixtures/ssr/linkedom-runner.mjs", import.meta.url),
    );
    await promisify(execFile)(process.execPath, [runner], { timeout: 5_000 });
  });

  it("preserves LinkeDOM DocumentFragment subclass construction", async () => {
    const server = await loadServer();
    await server.withServerDOM({ renderer: "linkedom" }, ({ window }) => {
      const Base = window.DocumentFragment;
      class Derived extends Base {}
      const fragment = new Derived();

      expect(fragment.nodeType).toBe(11);
      expect(fragment).toBeInstanceOf(Base);
      expect(fragment).toBeInstanceOf(Derived);
    });
  });

  it("isolates overlapping server DOM sessions", async () => {
    const server = await loadServer();
    const { promise: firstCanFinish, resolve: releaseFirst } =
      Promise.withResolvers<void>();
    const order: string[] = [];

    const first = server.withServerDOM(
      {},
      async ({ document, serializeRoot }) => {
        order.push("first:start");
        document.body.innerHTML = '<main id="first">First</main>';
        await firstCanFinish;
        order.push("first:end");
        return serializeRoot();
      },
    );
    const second = server.withServerDOM(
      {},
      async ({ document, serializeRoot }) => {
        order.push("second:start");
        document.body.innerHTML = '<main id="second">Second</main>';
        order.push("second:end");
        return serializeRoot();
      },
    );

    await vi.waitFor(() => expect(order).toEqual(["first:start"]));
    releaseFirst();

    await expect(first).resolves.toContain('<main id="first">First</main>');
    await expect(second).resolves.toContain('<main id="second">Second</main>');
    expect(order).toEqual([
      "first:start",
      "first:end",
      "second:start",
      "second:end",
    ]);
    expect("window" in globalThis).toBe(false);
    expect("document" in globalThis).toBe(false);
  });

  it("reuses the Hydro-bound DOM while resetting document and state", async () => {
    const server = await loadServer();
    let firstWindow: Window;

    await server.withServerDOM({}, ({ window, document, library }) => {
      firstWindow = window;
      library.hydro.requestValue = "first";
      document.body.innerHTML = '<main id="first">First</main>';
    });

    await server.withServerDOM({}, ({ window, document, library }) => {
      expect(window).toBe(firstWindow);
      expect(document.querySelector("#first")).toBeNull();
      expect(library.hydro.requestValue).toBeUndefined();
      const node = library.html`<main id="second">Second</main>`;
      expect(node).toBeInstanceOf(window.HTMLElement);
    });
  });

  it("disposes server renders and clears document-scoped state", async () => {
    const server = await loadServer();
    let cleanups = 0;

    await server.withServerDOM(
      { rendererOptions: ["", { url: "https://example.test/" }] },
      ({ document, window, library }) => {
        document.documentElement.setAttribute("data-request", "first");
        window.sessionStorage.setItem("request", "first");
        const node = library.html`<p>First request</p>`;
        library.onCleanup(() => cleanups++, node);
        library.render(node, document.body, false);
      },
    );

    await server.withServerDOM({}, ({ document, window }) => {
      expect(document.documentElement.hasAttribute("data-request")).toBe(false);
      expect(window.sessionStorage.getItem("request")).toBeNull();
    });

    expect(cleanups).toBe(1);
  });

  it.each(["happy-dom", "jsdom"] as const)(
    "disposes detached renders and ignores stale request promises in %s",
    async (renderer) => {
      const server = await loadServer();
      const stale = Promise.withResolvers<string>();
      const rejected = Promise.withResolvers<string>();
      const cleanup = vi.fn();
      const reportError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      try {
        await server.withServerDOM({ renderer }, ({ document, library }) => {
          const { hydro, onCleanup, render } = library;
          hydro.requestValue = stale.promise;
          hydro.requestError = rejected.promise;
          const node = document.createElement("p");
          onCleanup(cleanup, node);
          render(node, undefined, false);
          node.remove();
        });

        await server.withServerDOM({}, async ({ document, library }) => {
          const { hydro, render, setReactivity } = library;
          hydro.requestValue = "current";
          const node = document.createElement("p");
          node.textContent = "{{requestValue}}";
          setReactivity(node);
          render(node, undefined, false);
          stale.resolve("obsolete");
          rejected.reject(new Error("Obsolete request"));
          await new Promise<void>((complete) => setImmediate(complete));
          expect(node.textContent).toBe("current");
        });

        expect(cleanup).toHaveBeenCalledOnce();
        expect(reportError).not.toHaveBeenCalled();
      } finally {
        reportError.mockRestore();
      }
    },
  );

  it.each(["happy-dom", "jsdom"] as const)(
    "clears cookies between %s server sessions",
    async (renderer) => {
      const server = await loadServer();
      const options: import("../src/server").ServerDOMOptions =
        renderer === "happy-dom"
          ? { renderer, rendererOptions: { url: "https://example.test/" } }
          : {
              renderer,
              rendererOptions: ["", { url: "https://example.test/" }],
            };

      await server.withServerDOM(options, ({ document }) => {
        document.cookie = "request=first; Path=/";
        document.cookie = "scoped=first; Path=/private";
        expect(document.cookie).toBe("request=first");
      });

      await server.withServerDOM({}, ({ document, window }) => {
        expect(document.cookie).toBe("");
        window.history.replaceState(null, "", "/private");
        expect(document.cookie).toBe("");
      });
    },
  );

  it("clears happy-dom HTTP-only cookies", async () => {
    const server = await loadServer();
    const { default: WindowBrowserContext } =
      await import("happy-dom/lib/window/WindowBrowserContext.js");
    let cookieContainer: NonNullable<
      ReturnType<InstanceType<typeof WindowBrowserContext>["getBrowserContext"]>
    >["cookieContainer"];

    await server.withServerDOM(
      {
        renderer: "happy-dom",
        rendererOptions: { url: "https://example.test/" },
      },
      ({ window }) => {
        const context = new WindowBrowserContext(
          window as unknown as import("happy-dom").Window,
        ).getBrowserContext();
        if (!context) throw new Error("Happy DOM browser context unavailable");
        cookieContainer = context.cookieContainer;
        cookieContainer.addCookies([
          {
            key: "secret",
            value: "first",
            httpOnly: true,
            path: "/private",
            originURL: new window.URL("https://example.test/"),
          },
        ]);
        expect(cookieContainer.getCookies()).toHaveLength(1);
      },
    );

    expect(cookieContainer!.getCookies()).toHaveLength(0);
  });

  it("clears a supplied jsdom cookie jar, including HTTP-only cookies", async () => {
    const server = await loadServer();
    const { CookieJar } = await import("jsdom");
    const cookieJar = new CookieJar();

    await server.withServerDOM(
      {
        renderer: "jsdom",
        rendererOptions: ["", { url: "https://example.test/", cookieJar }],
      },
      () => {
        cookieJar.setCookieSync(
          "secret=first; HttpOnly; Path=/private",
          "https://example.test/private",
        );
        expect(
          cookieJar.getCookiesSync("https://example.test/private"),
        ).toHaveLength(1);
      },
    );

    expect(
      cookieJar.getCookiesSync("https://example.test/private"),
    ).toHaveLength(0);
  });

  it("restores globals when cookie cleanup fails", async () => {
    const server = await loadServer();
    const { CookieJar } = await import("jsdom");
    const cookieJar = new CookieJar();
    vi.spyOn(cookieJar, "removeAllCookies")
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("cookie cleanup failed"));

    await expect(
      server.withServerDOM(
        {
          renderer: "jsdom",
          rendererOptions: ["", { url: "https://example.test/", cookieJar }],
        },
        () => undefined,
      ),
    ).rejects.toThrow("cookie cleanup failed");
    expect("window" in globalThis).toBe(false);
    expect("document" in globalThis).toBe(false);
  });

  it("serializes through the session window held by its context", async () => {
    const server = await loadServer();
    server.setRenderer("jsdom");

    await server.withServerDOM({}, ({ window, document, serialize }) => {
      const node = document.createElement("p");
      node.append(document.createTextNode("Context"));
      const sessionWindow = window;

      globalThis.window = new Proxy(sessionWindow, {
        get(target, property) {
          if (property === "XMLSerializer") {
            return undefined;
          }
          return Reflect.get(target, property);
        },
      });

      expect(serialize(node)).toBe("Context");
    });
  });

  it("locks renderer configuration after initialization", async () => {
    const server = await loadServer();
    await server.withServerDOM({}, () => undefined);

    expect(() => server.setRenderer("happy-dom")).toThrow(
      "Server DOM renderer is locked to jsdom",
    );
    await expect(
      server.withServerDOM({ renderer: "happy-dom" }, () => undefined),
    ).rejects.toThrow("Server DOM already initialized with jsdom");
  });

  it("locks renderer options during concurrent initialization", async () => {
    const server = await loadServer();
    const first = server.getLibrary(["", { url: "https://first.example/" }]);
    const conflict = server.getLibrary([
      "",
      { url: "https://second.example/" },
    ]);
    const repeated = server.getLibrary();

    expect(() => server.setRenderer("happy-dom")).toThrow(
      "Server DOM renderer is locked to jsdom",
    );
    await expect(conflict).rejects.toThrow("Server DOM already initializing");
    const [library, reusedLibrary] = await Promise.all([first, repeated]);
    expect(reusedLibrary).toBe(library);
    expect(window.location.href).toBe("https://first.example/");
    expect(library.html`<div data-initialization-check></div>`).toBeInstanceOf(
      window.HTMLElement,
    );
  });

  it("allows retrying after renderer initialization fails", async () => {
    const server = await loadServer();
    server.setRenderer("jsdom");

    await expect(
      server.getLibrary(["", { url: "not a URL" }]),
    ).rejects.toThrow();
    await expect(
      server.getLibrary(["", { url: "https://retry.example/" }]),
    ).resolves.toBeDefined();
    expect(window.location.href).toBe("https://retry.example/");
  });

  it("rejects nested sessions instead of deadlocking", async () => {
    const server = await loadServer();

    await expect(
      server.withServerDOM({}, () => server.withServerDOM({}, () => "nested")),
    ).rejects.toThrow("withServerDOM() cannot be nested");
  });

  it("restores the previous DOM after a server session fails", async () => {
    const server = await loadServer();
    await server.getLibrary();
    const previousWindow = window;
    const previousDocument = document;
    document.body.innerHTML = '<main id="legacy">Legacy</main>';

    await expect(
      server.withServerDOM({}, async ({ document }) => {
        document.body.innerHTML = '<main id="temporary">Temporary</main>';
        throw new Error("render failed");
      }),
    ).rejects.toThrow("render failed");

    expect(window).toBe(previousWindow);
    expect(document).toBe(previousDocument);
    expect(document.querySelector("#legacy")).toBeNull();
    expect(document.querySelector("#temporary")).toBeNull();
  });
});
