import type { Window } from "happy-dom";
import type { JSDOM } from "jsdom";
import type { Renderer, RendererOptions } from "./server.js";

export type RendererWindow = typeof globalThis.window;

export type RendererSession = {
  window: RendererWindow;
  ready: Promise<void>;
  clearCookies: () => Promise<void>;
};

type RendererAdapter = {
  create(options?: unknown): Promise<RendererSession>;
};

const adapters: Record<Renderer, RendererAdapter> = {
  "happy-dom": {
    async create(options) {
      const { Window } = await import("happy-dom");
      const { default: WindowBrowserContext } =
        await import("happy-dom/lib/window/WindowBrowserContext.js");
      const window = new Window(
        (options ?? {}) as ConstructorParameters<typeof Window>[0],
      );
      const context = new WindowBrowserContext(window).getBrowserContext();
      if (!context) throw new Error("Happy DOM browser context unavailable");

      return {
        window: window as unknown as RendererWindow,
        clearCookies: async () => context.cookieContainer.clearCookies(),
        ready: (async () => {
          window.document.write("");
          await window.happyDOM.waitUntilComplete();
        })(),
      };
    },
  },
  jsdom: {
    async create(options) {
      const { JSDOM } = await import("jsdom");
      const dom = new JSDOM(
        ...((options ?? []) as ConstructorParameters<typeof JSDOM>),
      );

      return {
        window: dom.window as unknown as RendererWindow,
        ready: Promise.resolve(),
        clearCookies: () => dom.cookieJar.removeAllCookies(),
      };
    },
  },
  linkedom: {
    async create(options) {
      if (options !== undefined) {
        throw new Error("LinkeDOM does not accept renderer options");
      }
      const { parseHTML } = await import("linkedom");
      const globals: Record<string, unknown> = {};
      const { window, document } = parseHTML(
        "<!doctype html><html><head></head><body></body></html>",
        globals,
      );
      const NativeDocumentFragment = window.DocumentFragment;
      function DocumentFragment(
        this: InstanceType<typeof NativeDocumentFragment>,
      ) {
        const fragment = document.createDocumentFragment();
        if (new.target && new.target !== DocumentFragment) {
          Object.setPrototypeOf(fragment, new.target.prototype);
        }
        return fragment;
      }
      DocumentFragment.prototype = NativeDocumentFragment.prototype;
      globals.DocumentFragment = DocumentFragment;

      return {
        window: window as unknown as RendererWindow,
        ready: Promise.resolve(),
        clearCookies: async () => {
          Reflect.deleteProperty(document, "cookie");
        },
      };
    },
  },
};

export function createRenderer(
  renderer: Renderer,
  options?: RendererOptions,
): Promise<RendererSession> {
  const adapter = adapters[renderer];
  if (!adapter) throw new Error(`Unsupported renderer: ${renderer}`);
  return adapter.create(options);
}
