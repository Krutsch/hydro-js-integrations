import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { JSDOM } from "jsdom";
import { transformWithOxc } from "vite";
import { expect, it } from "vitest";
import { compileSSR } from "hydro-js-integrations/compiler";
import { createServerRenderer } from "hydro-js-integrations/server";
import { domRenderers } from "./ssr-assertions.mjs";

const source = `
function Card(h, product) {
  return h("article", { "data-id": product.id, title: product.name },
    h("h2", null, product.name),
    h("a", { href: product.href }, "View product"),
    ...(product.inStock ? [h("span", { "data-stock": "" }, "In stock")] : []),
    h("ul", null, ...product.tags.map((tag) => h("li", null, tag))),
  );
}

export function Catalog(h, template, view) {
  return h("main", { "data-page": view.page },
    h("section", { "aria-label": "Products" }, ...view.products.map((product) =>
      view.shadow
        ? h("shop-card", null, template({ shadowrootmode: "open" }, Card(h, product)))
        : Card(h, product),
    )),
    ...(typeof view.detail === "string" ? [h("aside", null, view.detail)] : []),
  );
}

export function DOMOnly(h) {
  return document.createElement("main");
}
`;

const options = { entries: ["Catalog"], filename: "catalog.mjs" };
const loadModule = (code: string) =>
  import(`data:text/javascript,${encodeURIComponent(code)}`);

function normalized(markup: string) {
  const fragment = JSDOM.fragment(markup);
  const container = fragment.ownerDocument.createElement("div");
  container.append(fragment);
  for (const element of container.querySelectorAll("*")) {
    const attributes = Array.from(
      element.attributes,
      ({ name, value }) => [name, value] as const,
    ).sort(([left], [right]) => left.localeCompare(right));
    for (const { name } of Array.from(element.attributes)) {
      element.removeAttribute(name);
    }
    for (const [name, value] of attributes) element.setAttribute(name, value);
  }
  return container.innerHTML;
}

it("keeps pure constants, template literals, logical expressions, and export aliases", async () => {
  const { default: Title, Heading } = await loadModule(
    compileSSR(
      `
    import { h } from "hydro-js";
    const fallback = "Untitled";
    function Title({ heading, enabled }) {
      const value = heading ?? fallback;
      const label = \`Page: \${value}\`;
      return h("h1", null, enabled !== false && !(!label) ? label : "Hidden");
    }
    export { Title as Heading };
    export default Title;
  `,
      { entries: ["default", "Heading"] },
    ),
  );
  expect(Title).toBe(Heading);
  expect(Title({ heading: "A < B" })).toBe("<h1>Page: A &lt; B</h1>");
  expect(Title({ heading: null })).toBe("<h1>Page: Untitled</h1>");
  expect(Title({ enabled: false })).toBe("<h1>Hidden</h1>");
  expect(() =>
    compileSSR(
      'const config = load(); function Title(h) { return h("p", null); }',
      { entries: ["Title"] },
    ),
  ).toThrow(/unsupported data expression/);
  expect(() =>
    compileSSR(
      'const Array = "data"; function Title(h) { return h("p", null, Array); }',
      { entries: ["Title"] },
    ),
  ).toThrow(/shadows a renderer built-in/);
});

it("streams the shell before awaiting escaped text and preserves suffix order", async () => {
  const { Page } = await loadModule(
    compileSSR(
      `
    import { h } from "hydro-js";
    export async function Page({ title, detail, note }) {
      return h("main", null, h("h1", null, title), h("aside", null, await detail), h("footer", null, await note));
    }
  `,
      { entries: ["Page"] },
    ),
  );
  const detail = Promise.withResolvers<string>();
  const note = Promise.withResolvers<string>();
  const stream = Page({
    title: "A & B",
    detail: detail.promise,
    note: note.promise,
  });
  expect(await stream.next()).toEqual({
    value: "<main><h1>A &amp; B</h1><aside>",
    done: false,
  });
  detail.resolve("Delivery <tomorrow>");
  expect(await stream.next()).toEqual({
    value: "Delivery &lt;tomorrow&gt;</aside><footer>",
    done: false,
  });
  note.resolve("Terms & details");
  expect(await stream.next()).toEqual({
    value: "Terms &amp; details</footer></main>",
    done: false,
  });
  expect(await stream.next()).toEqual({ value: undefined, done: true });

  const failure = Promise.withResolvers<string>();
  const broken = Page({
    title: "Error",
    detail: failure.promise,
    note: "Unused",
  });
  await broken.next();
  const pending = broken.next();
  failure.reject(new Error("No detail"));
  await expect(pending).rejects.toThrow("No detail");
});

it("lowers the named Hydro factory and nested destructured props without importing Hydro at render time", async () => {
  const code = compileSSR(
    `
    import { h as createElement } from "hydro-js";
    export function Greeting({ page: pageId, content: { title } }) {
      return createElement(createElement, null, createElement("h1", { "data-page": pageId }, title));
    }
  `,
    { entries: ["Greeting"] },
  );
  const { Greeting } = await loadModule(code);
  const server = await createServerRenderer({
    renderer: "compiler",
    render: Greeting,
  });
  expect(
    await server.render({ page: 'a"&', content: { title: "A < B" } }),
  ).toBe('<h1 data-page="a&quot;&amp;">A &lt; B</h1>');
  await server.close();
  expect(Object.hasOwn(globalThis, "window")).toBe(false);
  expect(code).not.toContain('from "hydro-js"');
  expect(() =>
    compileSSR(
      `
    import { h as createElement } from "hydro-js";
    export function Greeting({ createElement }) { return createElement("h1", null); }
  `,
      { entries: ["Greeting"] },
    ),
  ).toThrow(/shadows a renderer intrinsic/);
});

async function expectDOMParity(
  input: string,
  entry: string,
  views: readonly unknown[],
  output: readonly string[],
  factory: "argument" | "shadow" | "import" = "argument",
  renderers = domRenderers.filter((renderer) => renderer !== "linkedom"),
) {
  const runner = `
    import { getLibrary, setRenderer, withServerDOM } from "hydro-js-integrations/server";
    const { renderer, input, entry, views, factory } = JSON.parse(process.argv[1]);
    const url = "https://example.test/";
    setRenderer(renderer);
    await getLibrary(
      renderer === "jsdom"
        ? ["", { url }]
        : renderer === "happy-dom"
          ? { url }
          : undefined,
    );
    const moduleSource = factory === "import"
      ? input.replace('"hydro-js"', JSON.stringify(import.meta.resolve("hydro-js")))
      : input;
    const templateModule = await import("data:text/javascript," + encodeURIComponent(moduleSource));
    const results = [];
    for (const view of views) {
      results.push(await withServerDOM({}, ({ document, library: { h }, serialize }) => {
        function template(props, ...children) {
          const node = h("template", props);
          node.content.append(...children);
          return node;
        }
        const container = document.createElement("div");
        const args = factory === "import" ? [view] : factory === "shadow" ? [h, template, view] : [h, view];
        container.append(templateModule[entry](...args));
        return serialize(container);
      }));
    }
    console.log(JSON.stringify(results));
  `;
  const expected = output.map(normalized);
  await Promise.all(
    renderers.map(async (renderer) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          runner,
          JSON.stringify({ renderer, input, entry, views, factory }),
        ],
        { cwd: new URL("../", import.meta.url), timeout: 5_000 },
      );
      expect(JSON.parse(stdout).map(normalized), renderer).toEqual(expected);
    }),
  );
}

it("compiles Vite-transpiled TSX with local components, fragments, and mapped children", async () => {
  const filename = "catalog.tsx";
  const { code: transpiled } = await transformWithOxc(
    `
    import { h } from "hydro-js";
    type ItemProps = { label: string; index: number };
    function Item({ label, index }: ItemProps) {
      return <li data-index={index}>{label}</li>;
    }
    export function Example({ heading, labels }: { heading: string; labels: string[] }) {
      return <><h1>{heading}</h1><ol>{labels.map((label, index) => <Item label={label} index={index} />)}</ol><br /></>;
    }
  `,
    filename,
    { jsx: { runtime: "classic", pragma: "h", pragmaFrag: "h" } },
  );
  const code = compileSSR(transpiled, { entries: ["Example"], filename });
  const { Example }: { Example: (view: unknown) => string } =
    await loadModule(code);
  const views = [
    { heading: "A < B", labels: ["First & second", "Last"] },
    {
      heading: "Empty",
      labels: [],
    },
  ];
  const output = views.map(Example);
  expect(output).toEqual([
    '<h1>A &lt; B</h1><ol><li data-index="0">First &amp; second</li><li data-index="1">Last</li></ol><br>',
    "<h1>Empty</h1><ol></ol><br>",
  ]);
  expect(code).not.toContain('from "hydro-js"');
  expect(code).not.toContain(".map(");
  expect(() => Example({ heading: "Invalid", labels: "not an array" })).toThrow(
    /must be dense arrays/,
  );
  expect(() => Example({ heading: "Invalid", labels: Array(2) })).toThrow(
    /must be dense arrays/,
  );
  await expectDOMParity(transpiled, "Example", views, output, "import");
});

it("appends statement-level lists and passes matching internal props positionally", async () => {
  const filename = "grid.tsx";
  const { code: transpiled } = await transformWithOxc(
    `
    import { h } from "hydro-js";
    function Cell({ label, index }) {
      return <span data-index={index}>{label}</span>;
    }
    function Box({ title, children }) {
      return <section title={title}>{children}</section>;
    }
    function Note({ text }) {
      return <em>{text}</em>;
    }
    export function Leaf({ text }) {
      return <b>{text}</b>;
    }
    export function Grid({ rows, note, empty }) {
      return <main>
        {rows.map((row, rowIndex) => <ul data-row={rowIndex}>{row.map((label, index) => <li><Cell label={label} index={index} /></li>)}</ul>)}
        {empty ? <p>empty</p> : rows.map((row) => <i>{row.length}</i>)}
        <Box title={note}>{rows.map((row) => <u>{row[0]}</u>)}</Box>
        <Note text={note} extra={note} />
        <Cell index={-1} label={note} />
        {Note({ text: note })}
        <Leaf text={note} />
      </main>;
    }
  `,
    filename,
    { jsx: { runtime: "classic", pragma: "h", pragmaFrag: "h" } },
  );
  const code = compileSSR(transpiled, { entries: ["Grid", "Leaf"], filename });
  expect(code).toContain("function $render_Cell(label, index)");
  expect(code).toContain("$render_Cell(label, index)");
  expect(code).toContain("function $render_Box(title, children)");
  expect(code).not.toContain("$render_Box$props");
  expect(code).toContain('$render_Cell$props({ "index": ');
  expect(code).toContain('$render_Note$props({ "text": note, "extra": note');
  expect(code).toContain('function $render_Leaf({ "text": text })');
  expect(code).toContain('$render_Leaf({ "text": note, children: [] })');
  expect(code).toContain("let $out = ");
  const { Grid }: { Grid: (view: unknown) => string } = await loadModule(code);
  const views = [
    { rows: [["A & B", "C"], ["<D>"]], note: "N < 1", empty: false },
    { rows: [], note: "", empty: true },
  ];
  const output = views.map(Grid);
  expect(output).toEqual([
    '<main><ul data-row="0"><li><span data-index="0">A &amp; B</span></li><li><span data-index="1">C</span></li></ul><ul data-row="1"><li><span data-index="0">&lt;D&gt;</span></li></ul><i>2</i><i>1</i><section title="N &lt; 1"><u>A &amp; B</u><u>&lt;D&gt;</u></section><em>N &lt; 1</em><span data-index="-1">N &lt; 1</span><em>N &lt; 1</em><b>N &lt; 1</b></main>',
    '<main><p>empty</p><section title=""></section><em></em><span data-index="-1"></span><em></em><b></b></main>',
  ]);
  expect(() => Grid({ rows: [["A"], Array(1)], note: "" })).toThrow(
    /must be dense arrays/,
  );
  expect(() => Grid({ rows: [["A"], "B"], note: "" })).toThrow(
    /must be dense arrays/,
  );
  await expectDOMParity(transpiled, "Grid", views, output, "import");
});

it("evaluates internal component props in source order for positional and object calls", async () => {
  const { Order } = await loadModule(
    compileSSR(
      `
    import { h } from "hydro-js";
    function Pair({ a, b }) {
      return h("p", null, a, b);
    }
    export function Order({ view }) {
      return h("div", null,
        h(Pair, { a: view.a, b: view.b }),
        h(Pair, { b: view.b, a: view.a }),
        h(Pair, { a: view.a, b: view.b, c: view.c }),
        h(Pair, { a: view.a, b: view.b }, view.c),
        h(Pair, { ...view.spread }),
        Pair({ a: view.a, b: view.b }),
      );
    }
  `,
      { entries: ["Order"] },
    ),
  );
  const reads: string[] = [];
  const view = Object.fromEntries(
    Object.entries({ a: "A", b: "B", c: "C", spread: { a: "S", b: "T" } }).map(
      ([key, value]) => [key, { get: () => (reads.push(key), value) }],
    ),
  );
  expect(Order({ view: Object.defineProperties({}, view) })).toBe(
    "<div><p>AB</p><p>AB</p><p>AB</p><p>AB</p><p>ST</p><p>AB</p></div>",
  );
  expect(reads).toEqual(
    ["a", "b", "b", "a", "a", "b", "c", "a", "b", "c", "spread", "a", "b"],
  );
});

it("emits standalone HTML with the same structure as the Hydro DOM path", async () => {
  const code = compileSSR(source, options);
  const compiled = await loadModule(code);
  expect(Object.keys(compiled)).toEqual(["Catalog"]);
  expect(Reflect.has(globalThis, "document")).toBe(false);

  const special = 'literal &amp; <extras> "quotes"\u00a0';
  const products = [
    {
      id: "first",
      name: special,
      href: '/products/a?src="home"&x=1',
      inStock: true,
      tags: [special, "Fast"],
    },
    {
      id: "second",
      name: "Another",
      href: "/products/b",
      inStock: false,
      tags: [],
    },
  ];
  const views = [
    { page: special, detail: special, shadow: true, products },
    { page: "other", shadow: false, products: products.slice(1) },
  ];
  const output = views.map((view) => compiled.Catalog(view));
  expect(output[0]).toContain(
    "&amp;amp; &lt;extras&gt; &quot;quotes&quot;&nbsp;",
  );
  expect(output[1]).not.toContain("first");
  expect(() => compiled.Catalog({ ...views[0], page: {} })).toThrow(
    /must be strings/,
  );

  const fragment = JSDOM.fragment(output[0]);
  const roots = fragment.querySelectorAll<HTMLTemplateElement>(
    "shop-card > template",
  );
  expect(roots).toHaveLength(2);
  expect(roots[0].getAttribute("shadowrootmode")).toBe("open");
  const card = roots[0].content.querySelector("article")!;
  expect(card.getAttribute("title")).toBe(special);
  expect(card.querySelector("h2")?.textContent).toBe(special);
  expect(card.querySelector("a")?.getAttribute("href")).toBe(products[0].href);
  expect(
    Array.from(card.querySelectorAll("li"), ({ textContent }) => textContent),
  ).toEqual(products[0].tags);
  expect(roots[1].content.querySelector("[data-stock]")).toBeNull();

  await expectDOMParity(source, "Catalog", views, output, "shadow");
});

it("serializes void elements without closing tags and rejects children", async () => {
  const { Example } = await loadModule(
    compileSSR(
      'function Example(h) { return h("div", null, h("img", null), h("input", null), h("br", null)); }',
      { entries: ["Example"] },
    ),
  );
  expect(Example()).toBe("<div><img><input><br></div>");
  expect(() =>
    compileSSR('function Example(h) { return h("br", null, "extra"); }', {
      entries: ["Example"],
    }),
  ).toThrow(/unsupported children on void element br/);
});

it("keeps Hydro's primitive text and distinguishes attributes from reflected properties", async () => {
  const input = `
    export function Example(h, props) {
      return h("form", { id: props.id, title: undefined, class: null, "data-empty": null, "aria-busy": false },
        h("input", { name: "q", type: "search", placeholder: props.placeholder, disabled: props.disabled, required: "", checked: false }),
        h("img", { src: props.src, alt: null }),
        h("p", null, 0, false, null, undefined, -2, true, props.count),
        h("details", { open: true, hidden: "until-found" }, h("summary", null, "Details")),
      );
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const view = {
    id: null,
    placeholder: 'Search "&<',
    disabled: true,
    src: "/thumb.png",
    count: 3,
  };
  const markup = Example(view);
  expect(markup).toBe(
    '<form id="null" title="undefined" aria-busy="false">' +
      '<input name="q" type="search" placeholder="Search &quot;&amp;&lt;" disabled="">' +
      '<img src="/thumb.png" alt="null"><p>0falsenullundefined-2true3</p>' +
      '<details open="" hidden="until-found"><summary>Details</summary></details></form>',
  );
  const other = { ...view, id: "second", disabled: false, count: -10 };
  await expectDOMParity(
    input,
    "Example",
    [view, other],
    [markup, Example(other)],
  );
});

it("preserves source locations in compiler errors without parser locations", () => {
  expect(() =>
    compileSSR('function Example(h) {\r\n  return h("plaintext", null);\r\n}', {
      entries: ["Example"],
      filename: "example.ts",
    }),
  ).toThrow("example.ts:2:10: unsupported element tag");
});

it("explains how to call a local component with an injected factory", () => {
  expect(() =>
    compileSSR(
      `
      function Button(h, props) { return h("button", null, props.label); }
      export function Page(h, props) { return h(Button, props); }
    `,
      { entries: ["Page"] },
    ),
  ).toThrow(
    'unsupported injected h component call (use Button(h, ...) or import h from "hydro-js")',
  );
});

it("preserves enumerated attributes and hidden until-found", async () => {
  const source = `
    export function Example(h, props) {
      return h("div", { hidden: "until-found" },
        h("span", { draggable: true, spellcheck: false }, "Note"),
        h("a", { href: "#note", ...props }, "Find"));
    }
  `;
  const { Example } = await loadModule(
    compileSSR(source, { entries: ["Example"] }),
  );
  const props = { spellcheck: true, hidden: "until-found", draggable: false };
  const markup = Example(props);
  const root = JSDOM.fragment(markup);
  expect(root.firstElementChild?.getAttribute("hidden")).toBe("until-found");
  expect(root.querySelector<HTMLSpanElement>("span")?.draggable).toBe(true);
  expect(root.querySelector("span")?.getAttribute("spellcheck")).toBe("false");
  expect(root.querySelector("a")?.draggable).toBe(false);
  expect(root.querySelector("a")?.getAttribute("spellcheck")).toBe("true");
  expect(root.querySelector("a")?.getAttribute("hidden")).toBe("until-found");
  expect(
    Example({ draggable: null, spellcheck: undefined, hidden: true }),
  ).toContain('<a href="#note" hidden="">Find</a>');
  await expectDOMParity(source, "Example", [props], [markup]);
});

it("preserves button types in literal, dynamic, and spread attributes", async () => {
  const input = `
    export function Example(h, props) {
      return h("form", null,
        h("button", { type: "button" }, "Open"),
        h("button", { type: props.type }, "Save"),
        h("button", { ...props.attrs }, "Reset"));
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const view = { type: "submit", attrs: { type: "reset" } };
  const markup = Example(view);
  expect(markup).toBe(
    '<form><button type="button">Open</button>' +
      '<button type="submit">Save</button>' +
      '<button type="reset">Reset</button></form>',
  );
  await expectDOMParity(
    input,
    "Example",
    [view],
    [markup],
    "argument",
    domRenderers,
  );
  for (const type of ["BUTTON", "invalid", "", null, undefined]) {
    expect(() => Example({ ...view, type })).toThrow(/button\.type/);
    expect(() => Example({ ...view, attrs: { type } })).toThrow(/button\.type/);
  }
  expect(() =>
    compileSSR(
      'function Example(h) { return h("button", { type: "BUTTON" }); }',
      { entries: ["Example"] },
    ),
  ).toThrow(/button\.type \(expected button, submit, or reset\)/);
});

it("does not shadow source bindings when rendering spread attributes", async () => {
  const code = compileSSR(
    `const Set = "heading";
    export function Example(h, attrs) { return h("p", { ...attrs }, Set); }`,
    { entries: ["Example"] },
  );
  expect(code).not.toContain("$foreignCamelAttrs");
  const { Example } = await loadModule(code);
  expect(Example({ title: "intro" })).toBe('<p title="intro">heading</p>');
});

it("merges attribute spreads and omits event props from the HTML", async () => {
  const input = `
    export function Example(h, props) {
      return h("button", { class: "default", ...props.attrs, class: props.className,
        onclick: () => { throw new Error("SSR must not call this"); }, onfocus: props.onFocus,
      }, "Open");
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const attrs = {
    class: "from-spread",
    "aria-pressed": false,
    "data-icon": '&<"',
    disabled: true,
  };
  const view = { attrs, className: "chosen" };
  const markup = Example(view);
  expect(markup).toBe(
    '<button class="chosen" aria-pressed="false" data-icon="&amp;&lt;&quot;" disabled="">Open</button>',
  );
  expect(Example({ ...view, attrs: { ...attrs, onClick: "ignored" } })).toBe(
    markup,
  );
  expect(
    Example({
      attrs: { style: "color: red;", colspan: 2 },
      className: "chosen",
    }),
  ).toBe(
    '<button class="chosen" style="color: red;" colspan="2">Open</button>',
  );
  expect(() =>
    Example({ attrs: { tabIndex: 0 }, className: "chosen" }),
  ).toThrow(/unsupported.*attribute tabIndex/i);
  expect(() =>
    Example({ attrs: { "data-invalid name": "value" }, className: "chosen" }),
  ).toThrow(/unsupported.*attribute/i);
  expect(() => Example({ attrs: { role: null }, className: "chosen" })).toThrow(
    /not portable/,
  );
  await expectDOMParity(input, "Example", [view], [markup]);
});

it("preserves enumerable spread values and escaping while omitting symbol keys", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `
      export function Example(h, props) {
        return h("button", { ...props.attrs }, "Open");
      }
    `,
      { entries: ["Example"] },
    ),
  );
  const attrs = Object.defineProperty({}, "data-label", {
    enumerable: true,
    get: () => 'A & < "B"\u00a0',
  });
  Object.defineProperty(attrs, Symbol("ignored"), {
    value: "ignored",
    enumerable: true,
  });
  expect(Example({ attrs })).toBe(
    '<button data-label="A &amp; &lt; &quot;B&quot;&nbsp;">Open</button>',
  );
});

it("escapes from the first special character in text and attributes", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `
      export function Example(h, props) {
        return h("p", { title: props.value }, props.value);
      }
    `,
      { entries: ["Example"] },
    ),
  );
  const values = [
    "plain text",
    '&<>"\u00a0',
    `${"clean ".repeat(24)}&<>"\u00a0`,
    '"a&&b"',
  ];
  const expected = [
    '<p title="plain text">plain text</p>',
    '<p title="&amp;&lt;&gt;&quot;&nbsp;">&amp;&lt;&gt;"&nbsp;</p>',
    `<p title="${"clean ".repeat(24)}&amp;&lt;&gt;&quot;&nbsp;">${"clean ".repeat(24)}&amp;&lt;&gt;"&nbsp;</p>`,
    '<p title="&quot;a&amp;&amp;b&quot;">"a&amp;&amp;b"</p>',
  ];
  // Repeat the batch so each call starts after another escaped value.
  expect([...values, ...values].map((value) => Example({ value }))).toEqual([
    ...expected,
    ...expected,
  ]);
});

it("keeps rendered pages one-byte by referencing characters above Latin-1 in static literals", async () => {
  const literals = {
    ellipsis: "Filter products\u2026",
    quotes: "\u201cquoted\u201d \u2014 caf\u00e9 \u00a9 \u00a0",
    emoji: "Sale \u{1f600}!",
    markup: "\u2026 <b> & \u2026",
    cjk: "\u6f22\u5b57 \u2026",
    cyrillic: "\u041f\u0440\u0438\u0432\u0435\u0442",
    lone: "a\ud800b",
    reserved: "\u2026 </style>",
  };
  const { Example } = await loadModule(
    compileSSR(
      `
      export function Example(h) {
        return h("main", { title: ${JSON.stringify(literals.ellipsis)} },
          h("input", { placeholder: ${JSON.stringify(literals.markup)}, "data-emoji": ${JSON.stringify(literals.emoji)} }),
          h("p", null, ${JSON.stringify(literals.quotes)}),
          h("p", null, ${JSON.stringify(literals.emoji)}),
          h("p", null, ${JSON.stringify(literals.markup)}),
          h("p", { title: ${JSON.stringify(literals.cjk)} }, ${JSON.stringify(literals.cjk)}),
          h("p", null, ${JSON.stringify(literals.cyrillic)}),
          h("p", null, ${JSON.stringify(literals.lone)}),
          h("title", null, ${JSON.stringify(literals.ellipsis)}),
          h("textarea", null, ${JSON.stringify(literals.ellipsis)}),
          h("style", null, ${JSON.stringify(literals.ellipsis)}),
          h("script", null, ${JSON.stringify(literals.ellipsis)}),
        );
      }
    `,
      { entries: ["Example"] },
    ),
  );
  const markup = Example();
  expect(markup).toBe(
    '<main title="Filter products&#8230;">' +
      '<input placeholder="&#8230; &lt;b&gt; &amp; &#8230;" data-emoji="Sale &#128512;!">' +
      "<p>&#8220;quoted&#8221; &#8212; caf\u00e9 \u00a9 &nbsp;</p>" +
      "<p>Sale &#128512;!</p>" +
      "<p>&#8230; &lt;b&gt; &amp; &#8230;</p>" +
      `<p title="${literals.cjk}">${literals.cjk}</p>` +
      `<p>${literals.cyrillic}</p>` +
      "<p>a\ud800b</p>" +
      "<title>Filter products&#8230;</title>" +
      "<textarea>Filter products&#8230;</textarea>" +
      "<style>Filter products\u2026</style>" +
      "<script>Filter products\u2026</script></main>",
  );

  // The references and the literal characters parse to the same DOM.
  const literal = markup.replace(/&#(\d+);/g, (_, code) =>
    String.fromCodePoint(Number(code)),
  );
  expect(normalized(markup)).toBe(normalized(literal));
  const document = JSDOM.fragment(markup);
  expect(document.querySelector("input")?.getAttribute("placeholder")).toBe(
    "\u2026 <b> & \u2026",
  );
  expect(document.querySelector("title")?.textContent).toBe(literals.ellipsis);
  expect(document.querySelector("textarea")?.value).toBe(literals.ellipsis);

  const { Plain } = await loadModule(
    compileSSR(
      `export function Plain(h) {
        return h("p", { title: "Filter products\u2026" }, "Filter products\u2026", "caf\u00e9");
      }`,
      { entries: ["Plain"] },
    ),
  );
  expect(/[^\u0000-\u00ff]/.test(Plain())).toBe(false);
});

it("renders dynamic content attributes and reflected properties like $attribute()", async () => {
  const input = `
    export function Example(h, props) {
      return h("a", { class: props.value, "data-id": props.value, href: props.value, title: props.value }, "Link");
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const views = [
    { value: 'A & "B" <c>' },
    { value: null },
    { value: undefined },
    { value: 0 },
    { value: false },
  ];
  const markup = views.map((view) => Example(view));
  expect(markup).toEqual([
    '<a class="A &amp; &quot;B&quot; &lt;c&gt;" data-id="A &amp; &quot;B&quot; &lt;c&gt;" href="A &amp; &quot;B&quot; &lt;c&gt;" title="A &amp; &quot;B&quot; &lt;c&gt;">Link</a>',
    '<a href="null" title="null">Link</a>',
    '<a href="undefined" title="undefined">Link</a>',
    '<a class="0" data-id="0" href="0" title="0">Link</a>',
    '<a class="false" data-id="false" href="false" title="false">Link</a>',
  ]);
  expect(() => Example({ value: {} })).toThrow(
    "Compiled Hydro SSR values must be strings, numbers, booleans, null or undefined",
  );
  await expectDOMParity(input, "Example", views, markup);
});

it("emits fragments and multiple shadow children with boolean flags", async () => {
  const input = `
    export function Example(h, template, props) {
      return h(h, null,
        h("shop-card", null, template({ shadowrootmode: "open", shadowrootdelegatesfocus: props.focus,
          shadowrootclonable: true, shadowrootserializable: false },
          h({ children: [h("h2", null, props.title), h("p", null, "Details")] }),
          ...props.labels.map((label) => h("span", null, label)),
        )),
        h("hr", null),
      );
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const view = { title: "A & B", focus: true, labels: ["First", "Second"] };
  const markup = Example(view);
  expect(markup).toBe(
    '<shop-card><template shadowrootmode="open" shadowrootdelegatesfocus="" shadowrootclonable="">' +
      "<h2>A &amp; B</h2><p>Details</p><span>First</span><span>Second</span></template></shop-card><hr>",
  );
  const other = { ...view, focus: false, labels: [] };
  await expectDOMParity(
    input,
    "Example",
    [view, other],
    [markup, Example(other)],
    "shadow",
  );
});

it("rejects values whose DOM property behavior differs by backend", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `
    function Example(h, props) {
      return h(h, null, h("input", { type: props.type }), h("video", { ...props.videoAttrs }));
    }
  `,
      { entries: ["Example"] },
    ),
  );
  expect(
    Example({ type: "checkbox", videoAttrs: { poster: "/poster.png" } }),
  ).toBe('<input type="checkbox"><video poster="/poster.png"></video>');
  expect(() => Example({ type: "CHECKBOX" })).toThrow(/lowercase string/);
  expect(() => Example({ type: false })).toThrow(/lowercase string/);
  expect(() => Example({ type: "text", videoAttrs: { poster: null } })).toThrow(
    /not portable/,
  );
  expect(() =>
    compileSSR(
      'function Example(h) { return h("input", { type: "CHECKBOX" }); }',
      { entries: ["Example"] },
    ),
  ).toThrow(/expected a lowercase string/);
});

it("emits slot assignments and named slots like the Hydro DOM path", async () => {
  const input = `
    export function Example(h, props) {
      return h("bau-panel", null,
        h("slot", { name: props.name }, h("p", { slot: props.slot }, "Note")),
      );
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const view = { name: "body", slot: 'body&"' };
  const markup = Example(view);
  expect(markup).toBe(
    '<bau-panel><slot name="body"><p slot="body&amp;&quot;">Note</p></slot></bau-panel>',
  );
  expect(() => Example({ ...view, name: null })).toThrow(/not portable/);
  expect(() => Example({ ...view, slot: undefined })).toThrow(/not portable/);
  await expectDOMParity(
    input,
    "Example",
    [view],
    [markup],
    "argument",
    domRenderers,
  );
});

it("renders children passed to local components like Hydro h()", async () => {
  const input = `
    import { h } from "hydro-js";
    function Wrapper({ children }) {
      return h("section", null, h("strong", null, children.length), ...children);
    }
    export function Example({ label, notes }) {
      return h(Wrapper, { title: "ignored" }, h("em", null, label), ...[" & after", 0],
        notes.map((note) => h("i", null, note)));
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const views = [
    { label: "A < B", notes: ["First", "<last>"] },
    { label: "Second", notes: [] },
  ];
  const output = views.map(Example);
  expect(output).toEqual([
    "<section><strong>4</strong><em>A &lt; B</em> &amp; after0<i>First</i><i>&lt;last&gt;</i></section>",
    "<section><strong>4</strong><em>Second</em> &amp; after0</section>",
  ]);
  await expectDOMParity(
    input,
    "Example",
    views,
    output,
    "import",
    domRenderers,
  );
});

it("supports conditional object spreads in attributes like Hydro h()", async () => {
  const input = `
    import { h } from "hydro-js";
    export function Example({ enabled, label }) {
      return h("button", {
        ...{ ...(enabled ? { "aria-pressed": true, "data-label": label } : {}) },
        disabled: !enabled,
      }, "Toggle");
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const views = [
    { enabled: true, label: "A & B" },
    { enabled: false, label: "unused" },
  ];
  const output = views.map(Example);
  expect(output).toEqual([
    '<button aria-pressed="true" data-label="A &amp; B">Toggle</button>',
    '<button disabled="">Toggle</button>',
  ]);
  await expectDOMParity(
    input,
    "Example",
    views,
    output,
    "import",
    domRenderers,
  );
});

it("accepts property reads as spread and fragment child lists", async () => {
  const input = `
    import { h } from "hydro-js";
    export function Example({ page }) {
      return h("p", { title: page.title }, ...page.tags, h({ children: page.notes }));
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const views = [
    { page: { title: "Tags", tags: ["a & b", 0], notes: ["<note>"] } },
    { page: { title: "Empty", tags: [], notes: [] } },
  ];
  const output = views.map(Example);
  expect(output).toEqual([
    '<p title="Tags">a &amp; b0&lt;note&gt;</p>',
    '<p title="Empty"></p>',
  ]);
  await expectDOMParity(
    input,
    "Example",
    views,
    output,
    "import",
    domRenderers,
  );
});

it("flattens nested array literals in child lists", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `
        import { h } from "hydro-js";
        export function Example({ items }) {
          return h("ul", null, 0, [h("li", null, "first"), items.map((item) => h("li", null, item)), [1, [2]]]);
        }
      `,
      { entries: ["Example"] },
    ),
  );
  expect(Example({ items: ["a", "b"] })).toBe(
    "<ul>0<li>first</li><li>a</li><li>b</li>12</ul>",
  );
});

it("compiles SVG, raw text, RCDATA, and generic attributes for any element", async () => {
  const input = `
    import { h } from "hydro-js";
    export function Example({ fill, css, label, note, span }) {
      return h("section", { tabindex: "0", "data-x": label },
        h("style", null, css),
        h("svg", { viewBox: "0 0 20 20", width: 20, "aria-hidden": "true" },
          h("path", { d: "M0 0L20 20", fill }),
          h("foreignObject", { width: "10" }, h("span", null, label)),
        ),
        h("table", null, h("tbody", null, h("tr", null, h("td", { colspan: span, style: "color: red;" }, label)))),
        h("textarea", { rows: 2 }, note),
        h("pre", null, note),
        h("template", { id: "empty" }),
        h("rsjs-island", { "data-island": "cart" }, h("i", null, "x")),
      );
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const views = [
    {
      fill: "gold",
      css: "a > b { color: red }",
      label: "<x & y>",
      note: "line",
      span: 2,
    },
    { fill: "none", css: "", label: "plain", note: "text", span: null },
  ];
  const output = views.map(Example);
  expect(output[0]).toBe(
    '<section tabindex="0" data-x="&lt;x &amp; y&gt;"><style>a > b { color: red }</style>' +
      '<svg viewBox="0 0 20 20" width="20" aria-hidden="true"><path d="M0 0L20 20" fill="gold"></path>' +
      '<foreignObject width="10"><span>&lt;x &amp; y&gt;</span></foreignObject></svg>' +
      '<table><tbody><tr><td colspan="2" style="color: red;">&lt;x &amp; y&gt;</td></tr></tbody></table>' +
      '<textarea rows="2">\nline</textarea><pre>\nline</pre><template id="empty"></template>' +
      '<rsjs-island data-island="cart"><i>x</i></rsjs-island></section>',
  );
  expect(output[1]).toContain('<td style="color: red;">plain</td>');
  await expectDOMParity(input, "Example", views, output, "import");
  // The HTML parser drops one leading newline in textarea and pre, so it is doubled.
  expect(Example({ ...views[0], note: "\nline" })).toContain(
    '<textarea rows="2">\n\nline</textarea><pre>\n\nline</pre>',
  );
  expect(() => Example({ ...views[0], css: "</style><script>" })).toThrow(
    /<style> text cannot contain its end tag/,
  );
});

it("escapes foreign text while preserving HTML raw text at integration points", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `import { h } from "hydro-js";
      function Style({ css }) { return h("style", null, css); }
      export function Example({ css, attrs }) {
        return h("section", null,
          h("svg", { ...attrs }, h("style", null, css), h(Style, { css }),
            h("foreignObject", null, h(Style, { css }))),
          h("math", null,
            h("annotation-xml", { encoding: "text/html" }, h("style", null, css))));
      }`,
      { entries: ["Example"] },
    ),
  );
  const css = '.caption::after { content: "&amp; <"; }';
  const result = JSDOM.fragment(
    Example({ css, attrs: { viewBox: "0 0 20 20" } }),
  );
  expect(result.querySelector("svg")?.getAttribute("viewBox")).toBe(
    "0 0 20 20",
  );
  expect(
    Array.from(result.querySelectorAll("style"), (element) => [
      element.namespaceURI,
      element.textContent,
    ]),
  ).toEqual([
    ["http://www.w3.org/2000/svg", css],
    ["http://www.w3.org/2000/svg", css],
    ["http://www.w3.org/1999/xhtml", css],
    ["http://www.w3.org/1999/xhtml", css],
  ]);
});

it("validates joined raw text across child boundaries", async () => {
  const entries = ["Example"];
  for (const body of [
    'h("style", null, "</STY", "LE>")',
    'h("script", null, "<!", "--")',
  ]) {
    expect(() =>
      compileSSR(`export function Example(h) { return ${body}; }`, { entries }),
    ).toThrow(/text containing its end tag/);
  }
  const { Example } = await loadModule(
    compileSSR(
      `export function Example(h, { suffix }) {
        return h("style", null, "a > b { color: red }", suffix);
      }`,
      { entries },
    ),
  );
  expect(Example({ suffix: " /* ok */" })).toBe(
    "<style>a > b { color: red } /* ok */</style>",
  );
  const { Example: Split } = await loadModule(
    compileSSR(
      `export function Example(h, { start, end }) {
        return h("style", null, start, end);
      }`,
      { entries },
    ),
  );
  expect(() => Split({ start: "</sty", end: "le>" })).toThrow(
    /<style> text cannot contain its end tag/,
  );
});

it("preserves the first emitted newline after empty children", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `export function Example(h, { prefix }) {
        return h("div", null,
          h("pre", null, h({ children: [] }), "\\npre"),
          h("listing", null, prefix, "\\nlisting"),
          h("textarea", null, "", "\\ntextarea"));
      }`,
      { entries: ["Example"] },
    ),
  );
  const result = JSDOM.fragment(Example({ prefix: "" }));
  expect(
    Array.from(
      result.querySelectorAll("pre, listing, textarea"),
      (element) => element.textContent,
    ),
  ).toEqual(["\npre", "\nlisting", "\ntextarea"]);
});

it("reflects nullish option values in literal, dynamic, and spread props", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `export function Example(h, { value, attrs }) {
        return h("form", null,
          h("select", { name: "choice", multiple: true },
            h("option", { value: null, selected: true }, "Static"),
            h("option", { value, selected: true }, "Dynamic"),
            h("option", { ...attrs, selected: true }, "Spread")));
      }`,
      { entries: ["Example"] },
    ),
  );
  const { window } = new JSDOM(
    Example({ value: undefined, attrs: { value: null } }),
  );
  const form = window.document.querySelector("form")!;
  expect(new window.FormData(form).getAll("choice")).toEqual([
    "null",
    "undefined",
    "null",
  ]);
});

it("rejects live form values in props supplied by a spread", async () => {
  const { Example } = await loadModule(
    compileSSR(
      `export function Example(h, attrs) { return h("input", { ...attrs }); }`,
      { entries: ["Example"] },
    ),
  );
  expect(Example({ name: "choice" })).toBe('<input name="choice">');
  expect(() => Example({ value: "text" })).toThrow(
    /Unsupported compiled Hydro SSR attribute value/,
  );
});

it("serializes input defaultValue and reads literal array indexes", async () => {
  const input = `
    import { h } from "hydro-js";
    export function Example({ texts, groups }) {
      return h("form", null,
        h("input", { name: "q", defaultValue: texts[0] }),
        h("ul", null, ...groups[1].map((item) => h("li", null, item.texts[0]))),
      );
    }
  `;
  const { Example } = await loadModule(
    compileSSR(input, { entries: ["Example"] }),
  );
  const views = [
    {
      texts: ['a "b"'],
      groups: [[], [{ texts: ["one"] }, { texts: ["two"] }]],
    },
  ];
  const output = views.map(Example);
  expect(output[0]).toBe(
    '<form><input name="q" value="a &quot;b&quot;"><ul><li>one</li><li>two</li></ul></form>',
  );
  await expectDOMParity(input, "Example", views, output, "import");
  expect(() =>
    compileSSR(
      'export function Example(h, { texts, i }) { return h("p", null, texts[i]); }',
      { entries: ["Example"] },
    ),
  ).toThrow(/unsupported data expression/);
});

it("compiles document-level elements with escaped titles", async () => {
  const { Page } = await loadModule(
    compileSSR(
      `
        import { h } from "hydro-js";
        export function Page({ title }) {
          return h("html", { lang: "en" },
            h("head", null, h("meta", { charset: "utf-8" }), h("title", null, title)),
            h("body", null, h("main", null, title)),
          );
        }
      `,
      { entries: ["Page"] },
    ),
  );
  expect(Page({ title: "</title>&" })).toBe(
    '<html lang="en"><head><meta charset="utf-8"><title>&lt;/title&gt;&amp;</title></head>' +
      "<body><main>&lt;/title&gt;&amp;</main></body></html>",
  );
});

it.each([
  [source.replace('h("h2"', 'h("plaintext"'), /unsupported element tag/],
  [source.replace('h("h2"', 'h("1h"'), /unsupported element tag/],
  [
    source.replace(
      'h("h2", null, product.name)',
      'h("style", null, h("b", null))',
    ),
    /unsupported child of <style> \(expected text\)/,
  ],
  [
    source.replace(
      'h("h2", null, product.name)',
      'h("script", null, "</SCRIPT>")',
    ),
    /unsupported <script> text containing its end tag/,
  ],
  [
    source.replace(
      'h("h2", null, product.name)',
      'h("textarea", { value: product.name })',
    ),
    /unsupported attribute value/,
  ],
  [
    source.replace("title: product.name", "tabIndex: product.name"),
    /unsupported attribute tabIndex/,
  ],
  [
    source.replace(
      'h("h2", null, product.name)',
      'h("template", null, product.name)',
    ),
    /unsupported children on <template>/,
  ],
  [
    source.replace("title: product.name", "onclick: product.effects()"),
    /unsupported data expression/,
  ],
  [
    source.replace('shadowrootmode: "open"', 'shadowrootmode: "closed"'),
    /unsupported attribute shadowrootmode/,
  ],
  [source.replace('h("shop-card"', 'h("div"'), /unsupported shadow template/],
  [
    source.replace(
      '{ shadowrootmode: "open" }',
      "{ shadowrootclonable: true }",
    ),
    /expected shadowrootmode/,
  ],
  [
    source.replace(
      "function Card(h, product) {",
      "function Card(h, product) { product.effects();",
    ),
    /unsupported component Card/,
  ],
  [
    source.replace('h("h2", null, product.name)', "Card(h, product)"),
    /unsupported recursive component/,
  ],
  [`${source}\nCard = DOMOnly;`, /unsupported module statement/],
  [
    'import { h } from "hydro-js"; import "./setup.js"; export function Catalog() { return h("main", null); }',
    /unsupported import/,
  ],
  [
    'import { h } from "hydro-js"; export function Catalog({ Card }) { return h(Card, null); }',
    /unsupported dynamic JSX component/,
  ],
])("rejects unsupported source", (input, message) => {
  expect(() => compileSSR(input, options)).toThrow(message);
});

it("requires explicit entries and includes the source location in diagnostics", () => {
  expect(() => compileSSR(source, { entries: [] })).toThrow(
    /requires unique entry names/,
  );
  expect(() => compileSSR(source, { entries: ["Catalog", "Catalog"] })).toThrow(
    /requires unique entry names/,
  );
  expect(() =>
    compileSSR(source, { ...options, entries: ["DOMOnly"] }),
  ).toThrow(/catalog\.mjs:\d+:\d+: unsupported child call/);
});

it("loads the HTML parser only when compiling for the client", async () => {
  const runner = `
    import { registerHooks } from "node:module";
    const requested = [];
    registerHooks({
      resolve(specifier, context, next) {
        requested.push(specifier);
        return next(specifier, context);
      },
    });
    const { compileSSR, compileClient } = await import("hydro-js-integrations/compiler");
    const source = 'import { h } from "hydro-js"; export function Page() { return h("p", null, "x"); }';
    compileSSR(source, { entries: ["Page"] });
    const afterSSR = requested.includes("parse5");
    await compileClient(source, { entries: ["Page"] });
    console.log(JSON.stringify({ afterSSR, afterClient: requested.includes("parse5") }));
  `;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", runner],
    { cwd: new URL("../", import.meta.url), timeout: 10_000 },
  );
  expect(JSON.parse(stdout)).toEqual({ afterSSR: false, afterClient: true });
});
