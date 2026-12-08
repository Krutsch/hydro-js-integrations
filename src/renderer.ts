import type { Window } from "happy-dom";
import type { JSDOM } from "jsdom";
import type { html, TreeAdapter, TreeAdapterTypeMap } from "parse5";
import type { Renderer, RendererOptions } from "./server.js";

export type RendererWindow = typeof globalThis.window;

export type RendererSession = {
  window: RendererWindow;
  ready: Promise<void>;
  clearCookies: () => Promise<void>;
  serialize?: (element: Element) => string;
};

type RendererAdapter = {
  create(options?: unknown): Promise<RendererSession>;
};

type LinkeDOMTree = TreeAdapterTypeMap<
  Node,
  Node & ParentNode,
  ChildNode,
  Document,
  DocumentFragment,
  Element,
  Comment,
  Text,
  HTMLTemplateElement,
  DocumentType
>;

const linkeDOMSerializerAdapter = {
  isElementNode: (node): node is Element => node.nodeType === 1,
  isTextNode: (node): node is Text =>
    node.nodeType === 3 || node.nodeType === 4,
  isCommentNode: (node): node is Comment => node.nodeType === 8,
  isDocumentTypeNode: (node): node is DocumentType => node.nodeType === 10,
  getTagName: (element) => element.localName,
  getNamespaceURI: (element) => element.namespaceURI as html.NS,
  // LinkeDOM's NodeList and NamedNodeMap are already fresh Array subclasses,
  // and its Attr nodes carry no `namespace`/`prefix`, so parse5 can read them
  // directly instead of through per-node copies.
  getChildNodes: (node) => node.childNodes as unknown as ChildNode[],
  getAttrList: (element) =>
    element.attributes as unknown as { name: string; value: string }[],
  getTemplateContent: (template) => template.content,
  getParentNode: (node) => node.parentNode,
  getTextNodeContent: (node) => node.data,
  getCommentNodeContent: (node) => node.data,
  getDocumentTypeNodeName: (node) => node.name,
} satisfies Partial<TreeAdapter<LinkeDOMTree>>;

const linkeDOMSerializerOptions = {
  scriptingEnabled: false,
  treeAdapter: linkeDOMSerializerAdapter as TreeAdapter<LinkeDOMTree>,
};

const linkeDOMTemplateDocuments = new WeakMap<
  HTMLTemplateElement,
  WeakSet<Document>
>();

function patchLinkeDOMTemplateContent(
  window: RendererWindow,
  serialize: (element: Element) => string,
  serializeOuter: (element: Element) => string,
) {
  const prototype = window.HTMLTemplateElement.prototype;
  const documents = linkeDOMTemplateDocuments.get(prototype);
  if (documents) {
    documents.add(window.document);
    return;
  }

  const probe = window.document.createElement("div");
  probe.innerHTML = "<template>old</template>";
  const template = probe.querySelector("template")!;
  const content = template.content;
  content.replaceChildren("updated");
  const readsStaleTemplateMarkup = template.innerHTML !== "updated";
  const readsStaleInnerMarkup =
    probe.innerHTML !== "<template>updated</template>";
  const readsStaleOuterMarkup =
    template.outerHTML !== "<template>updated</template>" ||
    probe.outerHTML !== "<div><template>updated</template></div>";
  const clone = template.cloneNode(true) as HTMLTemplateElement;
  const clonesStaleContent =
    clone.content.firstChild?.nodeValue !== "updated" ||
    (probe.cloneNode(true) as Element).querySelector("template")?.content
      .firstChild?.nodeValue !== "updated";
  content.replaceChildren();
  const repopulatesClearedContent = template.content.hasChildNodes();
  template.innerHTML = "new";
  const leavesStaleContent = content.firstChild?.nodeValue !== "new";
  if (
    !repopulatesClearedContent &&
    !leavesStaleContent &&
    !readsStaleTemplateMarkup &&
    !readsStaleInnerMarkup &&
    !readsStaleOuterMarkup &&
    !clonesStaleContent
  ) {
    return;
  }

  const rendererDocuments = new WeakSet([window.document]);
  const elementPrototype = window.Element.prototype;
  const usesTemplateContent = (element: Element) =>
    rendererDocuments.has(element.ownerDocument) &&
    (element instanceof window.HTMLTemplateElement ||
      element.querySelector("template") !== null);

  if (repopulatesClearedContent) {
    const fragments = new WeakMap<HTMLTemplateElement, DocumentFragment>();
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "content")!;
    const getContent = descriptor.get!;
    Object.defineProperty(prototype, "content", {
      ...descriptor,
      get(this: HTMLTemplateElement): DocumentFragment {
        if (!rendererDocuments.has(this.ownerDocument)) {
          return getContent.call(this);
        }
        const existing = fragments.get(this);
        if (existing) return existing;
        const fragment = getContent.call(this) as DocumentFragment;
        fragments.set(this, fragment);
        return fragment;
      },
    });
  }
  if (readsStaleTemplateMarkup || leavesStaleContent) {
    const innerHTML =
      Object.getOwnPropertyDescriptor(prototype, "innerHTML") ??
      Object.getOwnPropertyDescriptor(elementPrototype, "innerHTML")!;
    Object.defineProperty(prototype, "innerHTML", {
      ...innerHTML,
      get(this: HTMLTemplateElement): string {
        return readsStaleTemplateMarkup &&
          rendererDocuments.has(this.ownerDocument)
          ? serialize(this)
          : innerHTML.get!.call(this);
      },
      set(this: HTMLTemplateElement, markup: string) {
        const content =
          leavesStaleContent && rendererDocuments.has(this.ownerDocument)
            ? this.content
            : undefined;
        innerHTML.set!.call(this, markup);
        content?.replaceChildren(
          ...Array.from(this.childNodes, (child) => child.cloneNode(true)),
        );
      },
    });
  }
  function patchMarkupGetter(
    property: "innerHTML" | "outerHTML",
    serializeMarkup: (element: Element) => string,
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(
      elementPrototype,
      property,
    )!;
    Object.defineProperty(elementPrototype, property, {
      ...descriptor,
      get(this: Element): string {
        return usesTemplateContent(this)
          ? serializeMarkup(this)
          : descriptor.get!.call(this);
      },
    });
  }
  if (readsStaleInnerMarkup) patchMarkupGetter("innerHTML", serialize);
  if (readsStaleOuterMarkup) patchMarkupGetter("outerHTML", serializeOuter);

  if (clonesStaleContent) {
    const cloneNode = elementPrototype.cloneNode;
    function cloneSubtree(node: Node): Node {
      const clone = node.cloneNode(false);
      const isTemplate = node instanceof window.HTMLTemplateElement;
      const source = isTemplate ? node.content : node;
      const target = isTemplate
        ? (clone as HTMLTemplateElement).content
        : clone;
      for (const child of source.childNodes) {
        target.appendChild(cloneSubtree(child));
      }
      return clone;
    }
    Object.defineProperty(elementPrototype, "cloneNode", {
      ...Object.getOwnPropertyDescriptor(elementPrototype, "cloneNode"),
      value(this: Element, deep = false): Node {
        return deep && usesTemplateContent(this)
          ? cloneSubtree(this)
          : cloneNode.call(this, deep);
      },
    });
  }
  linkeDOMTemplateDocuments.set(prototype, rendererDocuments);
}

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
      const [{ parseHTML }, { serialize, serializeOuter }] = await Promise.all([
        import("linkedom"),
        import("parse5"),
      ]);
      const globals: Record<string, unknown> = {};
      const { window: linkeDOMWindow, document } = parseHTML(
        "<!doctype html><html><head></head><body></body></html>",
        globals,
      );
      const window = linkeDOMWindow as unknown as RendererWindow;
      const serializeElement = (element: Element) =>
        serialize<LinkeDOMTree>(element, linkeDOMSerializerOptions);
      patchLinkeDOMTemplateContent(window, serializeElement, (element) =>
        serializeOuter<LinkeDOMTree>(element, linkeDOMSerializerOptions),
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
        window,
        ready: Promise.resolve(),
        serialize: serializeElement,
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
