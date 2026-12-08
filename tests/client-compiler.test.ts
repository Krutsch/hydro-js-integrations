import { parse } from "acorn";
import { expect, it } from "vitest";
import { compileClient } from "hydro-js-integrations/compiler";

it("compiles aliased JSX factories into static templates and direct bindings", async () => {
  const code = await compileClient(
    `
    import { h as element } from "hydro-js";
    const __hydroClient = "reserved";
    export function Row({ row, label, select }) {
      return element("tr", { bind: row },
        element("td", { class: "col-md-4" },
          element("a", { onclick: select, "aria-label": label }, label)));
    }
  `,
    { entries: ["Row"] },
  );
  expect(code).toContain("__hydroClient_Template");
  expect(code).toContain('<tr><td class=\\"col-md-4\\"><a> </a></td></tr>');
  expect(code).toContain('values[0], "bind"');
  expect(code).toContain('values[1], "onclick"');
  expect(code).not.toContain('element("tr"');
  expect(code).not.toContain("data:text/javascript");
  expect(code).not.toContain("parse5");
});

it("reuses preceding sibling references across static nodes", async () => {
  const code = await compileClient(
    `
    import { h } from "hydro-js";
    export function View({ first, middle, last }) {
      return h("div", null,
        h("span", null, first),
        h("span", null),
        h("span", { title: middle }, middle),
        h("span", null, last));
    }
  `,
    { entries: ["View"] },
  );
  expect(code).toContain("const node3 = node1.nextSibling.nextSibling;");
  expect(code).toContain("const node5 = node3.nextSibling;");
  expect(code).toContain('__hydroClientBind(node3, values[1], "title");');
  expect(code).toContain("__hydroClientBind(node4, values[2]);");
  expect(code).toContain("__hydroClient0([first, middle, middle, last])");
});

it("hoists exact literal text while preserving runtime slot order", async () => {
  const code = await compileClient(
    `
    import { h } from "hydro-js";
    export function View({ first, last }) {
      return h("section", null,
        h("h2", null, 'Account <profile> & "notes"'),
        h("p", null, first),
        h("pre", null, "\\nfirst line"),
        h("span", null, "\\r\\u0000"),
        h("em", null, ""),
        h("button", null, "Save"),
        h("p", null, last));
    }
  `,
    { entries: ["View"] },
  );
  expect(code).toContain("<h2>Account &lt;profile&gt; &amp;");
  expect(code).toContain("<pre> </pre><span> </span><em> </em>");
  expect(code).toContain("<button>Save</button>");
  expect(code).toContain(
    '__hydroClient0([first, "\\nfirst line", "\\r\\u0000", "", last])',
  );
});

it("uses a text slot when the parser would move literal text", async () => {
  const code = await compileClient(
    `import { h } from "hydro-js";
    export function View() { return h("table", null, "text"); }`,
    { entries: ["View"] },
  );
  expect(code).toContain("<table> </table>");
  expect(code).toContain('__hydroClient0(["text"])');
});

it("serializes static text and attributes with HTML escaping", async () => {
  const code = await compileClient(
    `
    import { h } from "hydro-js";
    export function View() {
      return h("div", {
        title: '<&>"',
        hidden: "until-found",
        disabled: false,
        "data-count": 3,
        role: "row",
      }, "text <&>\\u00a0");
    }
  `,
    { entries: ["View"] },
  );
  expect(code).toContain(
    '<div title=\\"&lt;&amp;&gt;&quot;\\" hidden=\\"until-found\\" data-count=\\"3\\" role=\\"row\\">text &lt;&amp;&gt;&nbsp;</div>',
  );
  expect(code).not.toContain("data:text/javascript");
});

it("keeps a reflected nullish option value in the client skeleton", async () => {
  const code = await compileClient(
    `import { h } from "hydro-js";
    export function View() {
      return h("select", null, h("option", { value: null }, "Default"));
    }`,
    { entries: ["View"] },
  );
  expect(code).toContain('<option value=\\"null\\">Default</option>');
});

it("reports invalid static types at their original client-source location", async () => {
  await expect(
    compileClient(
      `import { h } from "hydro-js";
export function View() {
  return h("button", { type: "nope" });
}`,
      { entries: ["View"], filename: "view.js" },
    ),
  ).rejects.toThrow(/view\.js:3:\d+: unsupported button\.type/);
  for (const [props, error] of [
    ["{ role: null }", /view\.js:3:\d+: unsupported nullish role/],
    ["{ title: /x/ }", /view\.js:3:\d+: unsupported title value/],
  ] as const) {
    await expect(
      compileClient(
        `import { h } from "hydro-js";
export function View() {
  return h("div", ${props});
}`,
        { entries: ["View"], filename: "view.js" },
      ),
    ).rejects.toThrow(error);
  }
});

it("preserves the hashbang and module directive prologue", async () => {
  const code = await compileClient(
    `#!/usr/bin/env node
    "use client"
    "use strict";
    import { h } from "hydro-js";
    export function View() { return h("p", null, "hello"); }
  `,
    { entries: ["View"] },
  );
  expect(code.startsWith("#!/usr/bin/env node\n")).toBe(true);
  const { body } = parse(code, { ecmaVersion: "latest", sourceType: "module" });
  expect(body.slice(0, 2)).toMatchObject([
    { directive: "use client" },
    { directive: "use strict" },
  ]);
  expect(body[2].type).toBe("ImportDeclaration");
});

it("compiles static SVG, raw text, and generic attributes into templates", async () => {
  const code = await compileClient(
    `
    import { h } from "hydro-js";
    export function View({ label, select }) {
      return h("div", { tabindex: "0" },
        h("style", null, "a > b { color: red }"),
        h("svg", { viewBox: "0 0 20 20", "aria-label": label, onclick: select },
          h("path", { d: "M0 0L20 20", "data-label": label })),
        h("span", null, label),
        h("input", { defaultValue: "a&b" }));
    }
  `,
    { entries: ["View"] },
  );
  expect(code).toContain(
    '<div tabindex=\\"0\\"><style>a > b { color: red }</style><svg viewBox=\\"0 0 20 20\\"><path d=\\"M0 0L20 20\\"></path></svg><span> </span><input value=\\"a&amp;b\\"></div>',
  );
  expect(code).toContain('"aria-label"');
  expect(code).toContain('"data-label"');
});

it("hoists foreign style text and binds HTML props inside foreignObject", async () => {
  const code = await compileClient(
    `import { h } from "hydro-js";
    export function View({ label }) {
      return h("svg", null, h("style", null, '.a::after { content: "&amp;"; }'),
        h("foreignObject", null, h("span", { title: label }, label)));
    }`,
    { entries: ["View"] },
  );
  expect(code).toContain("&amp;amp;");
  expect(code).toContain("<foreignObject><span> </span></foreignObject>");
  expect(code).toContain('values[0], "title"');
});

it("rejects unsupported or parser-repaired source rather than changing its meaning", async () => {
  const cases = [
    ['h("p", null, h("div", null))', /HTML root/],
    ['h("table", null, h("tr", null))', /HTML nesting/],
    ['h("p", null, props.first, props.last)', /adjacent text/],
    ["h(props.tag, null)", /element tag/],
    ['h("p", { ...props })', /prop syntax/],
    ['h("p", null, props.items.map(item => item))', /static h call/],
    ['h("input", { value: props.value })', /prop value/],
    ['h("input", null, "child")', /children on void/],
    ['h("svg", { viewBox: props.box })', /dynamic viewBox on <svg>/],
    ['h("svg", null, h("path", { d: props.d }))', /dynamic d on <path>/],
    ['h("template", null, h("b", null))', /HTML nesting/],
    ['h("plaintext", null)', /element tag/],
    ['h("style", null, "</style>")', /<style> text containing its end tag/],
  ] as const;
  for (const [expression, error] of cases) {
    await expect(
      compileClient(
        `
      import { h } from "hydro-js";
      export function View(props) { return ${expression}; }
    `,
        { entries: ["View"], filename: "view.js" },
      ),
    ).rejects.toThrow(error);
  }
  await expect(
    compileClient(
      `
    import { h } from "hydro-js";
    export function View({ h }) { return h("p", null); }
  `,
      { entries: ["View"] },
    ),
  ).rejects.toThrow(/shadows/);
});
