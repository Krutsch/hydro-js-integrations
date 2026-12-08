import assert from "node:assert/strict";
import {
  createServerRenderer,
  getRenderer,
  setRenderer,
  withServerDOM,
} from "hydro-js-integrations/server";
import { JSDOM } from "jsdom";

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

    const fallbackText = "Literal <em>example</em> & text";
    const fallback = document.createElement("noscript");
    fallback.textContent = fallbackText;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const svgLabel = document.createElementNS(svg.namespaceURI, "text");
    const svgLabelText = "A < B & C";
    svgLabel.append(document.createCDATASection(svgLabelText));
    svg.append(svgLabel);
    node.replaceChildren(fallback, svg);

    const output = new JSDOM(`<!doctype html><body>${serialize(node)}</body>`)
      .window.document;
    const parsedFallback = output.querySelector("noscript");
    assert.deepEqual(
      {
        fallbackText: parsedFallback?.textContent,
        fallbackElements: parsedFallback?.childElementCount,
        svgLabel: output.querySelector("svg text")?.textContent,
      },
      { fallbackText, fallbackElements: 0, svgLabel: svgLabelText },
    );

    const link = document.createElementNS(svg.namespaceURI, "use");
    link.setAttribute("x", "1");
    link.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", "#a & b");
    link.setAttribute("data-quote", 'say "hi"');
    node.replaceChildren(link);
    assert.match(
      serialize(node),
      /^<use(?: x="1"| xlink:href="#a &amp; b"| data-quote="say &quot;hi&quot;"){3}><\/use>$/,
    );

    const template = document.createElement("template");
    template.setAttribute("shadowrootmode", "open");
    const span = document.createElement("span");
    span.setAttribute("data-value", 'literal &amp; "quoted"');
    span.append("Shadow & text");
    template.content.append(span);
    node.replaceChildren(template);
    assert.equal(
      serialize(node),
      '<template shadowrootmode="open"><span data-value="literal &amp;amp; &quot;quoted&quot;">Shadow &amp; text</span></template>',
    );

    const content = template.content;
    template.innerHTML = "<p>Before</p>";
    assert.equal(
      serialize(node),
      '<template shadowrootmode="open"><p>Before</p></template>',
    );
    template.innerHTML = "<p>After</p>";
    assert.equal(content.firstChild?.textContent, "After");
    content.append(" & more");
    assert.equal(
      serialize(node),
      '<template shadowrootmode="open"><p>After</p> &amp; more</template>',
    );
    template.innerHTML = "";
    assert.equal(
      serialize(node),
      '<template shadowrootmode="open"></template>',
    );

    const parsed = document.createElement("div");
    parsed.innerHTML = "<template><p>Original</p></template>";
    const parsedTemplate = parsed.firstElementChild;
    const parsedContent = parsedTemplate.content;
    assert.equal(serialize(parsed), "<template><p>Original</p></template>");
    assert.equal(
      parsed.cloneNode(true).outerHTML,
      "<div><template><p>Original</p></template></div>",
    );
    parsedContent.replaceChildren();
    assert.equal(serialize(parsed), "<template></template>");
    assert.equal(parsed.innerHTML, "<template></template>");
    assert.equal(parsedTemplate.content, parsedContent);
    assert.equal(parsedContent.hasChildNodes(), false);
    assert.equal(parsedTemplate.innerHTML, "");
    parsedContent.append("New & text");
    const editedTemplateMarkup = "<template>New &amp; text</template>";
    assert.equal(serialize(parsed), editedTemplateMarkup);
    assert.equal(parsed.innerHTML, editedTemplateMarkup);
    assert.equal(parsedTemplate.innerHTML, "New &amp; text");

    const deepClone = parsedTemplate.cloneNode(true);
    assert.equal(serialize(deepClone), "New &amp; text");
    assert.equal(deepClone.outerHTML, "<template>New &amp; text</template>");
    assert.notEqual(deepClone.content.firstChild, parsedContent.firstChild);
    assert.equal(serialize(parsedTemplate.cloneNode(false)), "");
    deepClone.content.append(" copy");
    assert.equal(parsedTemplate.innerHTML, "New &amp; text");
    assert.equal(deepClone.innerHTML, "New &amp; text copy");

    const parsedClone = parsed.cloneNode(true);
    assert.equal(serialize(parsedClone), editedTemplateMarkup);
    assert.equal(parsedClone.innerHTML, editedTemplateMarkup);
    assert.equal(parsedClone.outerHTML, `<div>${editedTemplateMarkup}</div>`);
    assert.equal(serialize(parsed.cloneNode(false)), "");

    const host = document.createElement("test-host");
    const addedTemplate = document.createElement("template");
    addedTemplate.setAttribute("shadowrootmode", "open");
    addedTemplate.content.append("Added");
    host.append(addedTemplate, parsed);
    const fragment = document.createDocumentFragment();
    fragment.append(host);
    const fragmentClone = fragment.cloneNode(true);
    assert.equal(
      serialize(fragmentClone.firstElementChild),
      '<template shadowrootmode="open">Added</template><div><template>New &amp; text</template></div>',
    );
    assert.notEqual(
      fragmentClone.querySelector("template").content.firstChild,
      addedTemplate.content.firstChild,
    );

    const nested = document.createElement("template");
    nested.innerHTML = "<div><template>Original</template></div>";
    nested.content.querySelector("template").content.replaceChildren("Updated");
    assert.equal(
      nested.cloneNode(true).innerHTML,
      "<div><template>Updated</template></div>",
    );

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
