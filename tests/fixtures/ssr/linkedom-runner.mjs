import assert from "node:assert/strict";
import {
  createServerRenderer,
  getRenderer,
  setRenderer,
  withServerDOM,
} from "hydro-js-integrations/server";

let cleanups = 0;
let mounts = 0;
let storageClears = 0;
let firstWindow;
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  value: { clear: () => storageClears++ },
});

await withServerDOM(
  { renderer: "linkedom" },
  async ({ window, document, library, serializeRoot, serialize }) => {
    assert.equal(getRenderer(), "linkedom");
    assert.equal(window.NodeFilter, undefined);
    assert.equal(library.reactive, (await import("hydro-js")).reactive);
    firstWindow = window;

    const label = library.reactive("before");
    const node = library.html`<article data-label=${label}>${label}</article>`;
    library.onMount(() => mounts++, node);
    library.onCleanup(() => {
      cleanups++;
      library.unset(label);
    }, node);
    library.render(node, undefined, false);

    label("after");
    assert.equal(
      serializeRoot(),
      '<head></head><body><article data-label="after">after</article></body>',
    );
    node.replaceChildren(
      document.createTextNode("<script>&"),
      document.createComment("keep"),
    );
    assert.equal(serialize(node), "&lt;script&gt;&amp;<!--keep-->");
    node.remove();
    library.hydro.linkedomRequest = "first";
    document.cookie = "request=first";
    document.documentElement.setAttribute("data-request", "first");
  },
);

const server = await createServerRenderer({
  renderer: "linkedom",
  render(label, { window, document, library, serializeRoot }) {
    assert.equal(window, firstWindow);
    assert.equal(document.cookie, undefined);
    assert.equal(document.documentElement.hasAttribute("data-request"), false);
    assert.equal(library.hydro.linkedomRequest, undefined);
    assert.equal(serializeRoot(), "<head></head><body></body>");
    library.render(library.h("main", null, label), undefined, false);
  },
});
assert.equal(
  await server.render("second"),
  "<head></head><body><main>second</main></body>",
);
await server.close();

assert.equal(cleanups, 1);
assert.equal(mounts, 0);
assert.equal(storageClears, 0);
assert.equal(Object.hasOwn(globalThis, "window"), false);
assert.equal(Object.hasOwn(globalThis, "document"), false);
assert.throws(() => setRenderer("jsdom"), /locked to linkedom/);
