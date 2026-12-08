const linkeDOMSerializerAdapter = {
    isElementNode: (node) => node.nodeType === 1,
    isTextNode: (node) => node.nodeType === 3 || node.nodeType === 4,
    isCommentNode: (node) => node.nodeType === 8,
    isDocumentTypeNode: (node) => node.nodeType === 10,
    getTagName: (element) => element.localName,
    getNamespaceURI: (element) => element.namespaceURI,
    // LinkeDOM's NodeList and NamedNodeMap are already fresh Array subclasses,
    // and its Attr nodes carry no `namespace`/`prefix`, so parse5 can read them
    // directly instead of through per-node copies.
    getChildNodes: (node) => node.childNodes,
    getAttrList: (element) => element.attributes,
    getTemplateContent: (template) => template.content,
    getParentNode: (node) => node.parentNode,
    getTextNodeContent: (node) => node.data,
    getCommentNodeContent: (node) => node.data,
    getDocumentTypeNodeName: (node) => node.name,
};
const linkeDOMSerializerOptions = {
    scriptingEnabled: false,
    treeAdapter: linkeDOMSerializerAdapter,
};
const linkeDOMTemplateDocuments = new WeakMap();
function patchLinkeDOMTemplateContent(window, serialize, serializeOuter) {
    const prototype = window.HTMLTemplateElement.prototype;
    const documents = linkeDOMTemplateDocuments.get(prototype);
    if (documents) {
        documents.add(window.document);
        return;
    }
    const probe = window.document.createElement("div");
    probe.innerHTML = "<template>old</template>";
    const template = probe.querySelector("template");
    const content = template.content;
    content.replaceChildren("updated");
    const readsStaleTemplateMarkup = template.innerHTML !== "updated";
    const readsStaleInnerMarkup = probe.innerHTML !== "<template>updated</template>";
    const readsStaleOuterMarkup = template.outerHTML !== "<template>updated</template>" ||
        probe.outerHTML !== "<div><template>updated</template></div>";
    const clone = template.cloneNode(true);
    const clonesStaleContent = clone.content.firstChild?.nodeValue !== "updated" ||
        probe.cloneNode(true).querySelector("template")?.content
            .firstChild?.nodeValue !== "updated";
    content.replaceChildren();
    const repopulatesClearedContent = template.content.hasChildNodes();
    template.innerHTML = "new";
    const leavesStaleContent = content.firstChild?.nodeValue !== "new";
    if (!repopulatesClearedContent &&
        !leavesStaleContent &&
        !readsStaleTemplateMarkup &&
        !readsStaleInnerMarkup &&
        !readsStaleOuterMarkup &&
        !clonesStaleContent) {
        return;
    }
    const rendererDocuments = new WeakSet([window.document]);
    const elementPrototype = window.Element.prototype;
    const usesTemplateContent = (element) => rendererDocuments.has(element.ownerDocument) &&
        (element instanceof window.HTMLTemplateElement ||
            element.querySelector("template") !== null);
    if (repopulatesClearedContent) {
        const fragments = new WeakMap();
        const descriptor = Object.getOwnPropertyDescriptor(prototype, "content");
        const getContent = descriptor.get;
        Object.defineProperty(prototype, "content", {
            ...descriptor,
            get() {
                if (!rendererDocuments.has(this.ownerDocument)) {
                    return getContent.call(this);
                }
                const existing = fragments.get(this);
                if (existing)
                    return existing;
                const fragment = getContent.call(this);
                fragments.set(this, fragment);
                return fragment;
            },
        });
    }
    if (readsStaleTemplateMarkup || leavesStaleContent) {
        const innerHTML = Object.getOwnPropertyDescriptor(prototype, "innerHTML") ??
            Object.getOwnPropertyDescriptor(elementPrototype, "innerHTML");
        Object.defineProperty(prototype, "innerHTML", {
            ...innerHTML,
            get() {
                return readsStaleTemplateMarkup &&
                    rendererDocuments.has(this.ownerDocument)
                    ? serialize(this)
                    : innerHTML.get.call(this);
            },
            set(markup) {
                const content = leavesStaleContent && rendererDocuments.has(this.ownerDocument)
                    ? this.content
                    : undefined;
                innerHTML.set.call(this, markup);
                content?.replaceChildren(...Array.from(this.childNodes, (child) => child.cloneNode(true)));
            },
        });
    }
    function patchMarkupGetter(property, serializeMarkup) {
        const descriptor = Object.getOwnPropertyDescriptor(elementPrototype, property);
        Object.defineProperty(elementPrototype, property, {
            ...descriptor,
            get() {
                return usesTemplateContent(this)
                    ? serializeMarkup(this)
                    : descriptor.get.call(this);
            },
        });
    }
    if (readsStaleInnerMarkup)
        patchMarkupGetter("innerHTML", serialize);
    if (readsStaleOuterMarkup)
        patchMarkupGetter("outerHTML", serializeOuter);
    if (clonesStaleContent) {
        const cloneNode = elementPrototype.cloneNode;
        function cloneSubtree(node) {
            const clone = node.cloneNode(false);
            const isTemplate = node instanceof window.HTMLTemplateElement;
            const source = isTemplate ? node.content : node;
            const target = isTemplate
                ? clone.content
                : clone;
            for (const child of source.childNodes) {
                target.appendChild(cloneSubtree(child));
            }
            return clone;
        }
        Object.defineProperty(elementPrototype, "cloneNode", {
            ...Object.getOwnPropertyDescriptor(elementPrototype, "cloneNode"),
            value(deep = false) {
                return deep && usesTemplateContent(this)
                    ? cloneSubtree(this)
                    : cloneNode.call(this, deep);
            },
        });
    }
    linkeDOMTemplateDocuments.set(prototype, rendererDocuments);
}
const adapters = {
    "happy-dom": {
        async create(options) {
            const { Window } = await import("happy-dom");
            const { default: WindowBrowserContext } = await import("happy-dom/lib/window/WindowBrowserContext.js");
            const window = new Window((options ?? {}));
            const context = new WindowBrowserContext(window).getBrowserContext();
            if (!context)
                throw new Error("Happy DOM browser context unavailable");
            return {
                window: window,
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
            const dom = new JSDOM(...(options ?? []));
            return {
                window: dom.window,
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
            const globals = {};
            const { window: linkeDOMWindow, document } = parseHTML("<!doctype html><html><head></head><body></body></html>", globals);
            const window = linkeDOMWindow;
            const serializeElement = (element) => serialize(element, linkeDOMSerializerOptions);
            patchLinkeDOMTemplateContent(window, serializeElement, (element) => serializeOuter(element, linkeDOMSerializerOptions));
            const NativeDocumentFragment = window.DocumentFragment;
            function DocumentFragment() {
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
export function createRenderer(renderer, options) {
    const adapter = adapters[renderer];
    if (!adapter)
        throw new Error(`Unsupported renderer: ${renderer}`);
    return adapter.create(options);
}
