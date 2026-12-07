import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { compileClient } from "hydro-js-integrations/compiler";
import { chromium } from "playwright";

const buttonText = 'Remove <row> & "quoted"';
const source = `
import { h, reactive, getValue, ternary, onCleanup, unset, view,
  render, setGlobalSchedule, setReuseElements } from "hydro-js";
export function Row({ row, id, label, className, select, remove }) {
  return h("tr", { class: className, bind: row },
    h("td", { "data-id": id }, id),
    h("td", null, h("a", {
      onclick: select, "data-literal": "one\\r\\ntwo\\u0000three",
    }, label)),
    h("td", null,
      h("button", { type: "button", onclick: remove }, ${JSON.stringify(buttonText)}),
      h("pre", null, "\\nfirst line"),
      h("span", null, "\\r\\u0000"),
      h("em", null, "")));
}
setGlobalSchedule(false);
setReuseElements(false);
const data = reactive([]);
const selected = reactive(-1);
const tbody = document.querySelector("tbody");
let cleaned = 0;
view(tbody, data, (item, index) => {
  const className = ternary(value => value === item.id, "danger", "", selected);
  const row = Row({ row: data[index], id: item.id, label: data[index].label, className,
    select() { selected(item.id); return false; },
    remove() {
      const index = getValue(data).findIndex(row => row?.id === item.id);
      data[index](null);
    },
  });
  onCleanup(() => { cleaned++; unset(className); }, row);
  return row;
});
globalThis.app = {
  data, selected,
  run() { data([{id: 1, label: "one"}, {id: 2, label: "two"}]); },
  swap() { data(rows => { [rows[0], rows[1]] = [rows[1], rows[0]]; }); },
  clear() { data([]); selected(null); },
  get cleaned() { return cleaned; },
};
`;

test("compiled rows preserve native events, attributes, text, identity and cleanup under strict CSP", async () => {
  const compiled = await compileClient(source, { entries: ["Row"] });
  const hydroURL = new URL(import.meta.resolve("hydro-js"));
  const [hydro, reactivity] = await Promise.all([
    readFile(hydroURL, "utf8"),
    readFile(new URL("reactivity.js", hydroURL), "utf8"),
  ]);
  const browser = await chromium.launch();
  try {
    for (const [name, code] of [
      ["runtime", source],
      ["compiled", compiled],
    ]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("http://client.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/")
          return route.fulfill({
            contentType: "text/html",
            headers: {
              "Content-Security-Policy":
                "default-src 'none'; script-src 'self'",
            },
            body: '<!doctype html><table><tbody></tbody></table><script type="module" src="/app.js"></script>',
          });
        if (path === "/app.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: code.replaceAll('"hydro-js"', '"/hydro.js"'),
          });
        if (path === "/hydro.js" || path === "/reactivity.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: path === "/hydro.js" ? hydro : reactivity,
          });
        return route.fulfill({ status: 404 });
      });
      try {
        await page.goto("http://client.test/");
        const result = await page.evaluate(async () => {
          const before = document.querySelectorAll("tr").length;
          app.run();
          const first = document.querySelectorAll("tr")[0];
          const second = document.querySelectorAll("tr")[1];
          const during = document.querySelectorAll("tr").length;
          const link = first.querySelector("a");
          const literal = link.getAttribute("data-literal");
          const literalText = Array.from(
            first.querySelectorAll("button, pre, span, em"),
            (node) => node.textContent,
          );
          const cancelled = !link.dispatchEvent(
            new MouseEvent("click", { cancelable: true }),
          );
          const selected = first.className === "danger";
          app.swap();
          app.data[0].label('two <img src=x onerror="throw 1"> & "quoted"');
          const swapped =
            document.querySelectorAll("tr")[0] === second &&
            document.querySelectorAll("tr")[1] === first;
          const text = second.querySelector("a").textContent;
          const safe = !second.querySelector("img");
          first.querySelector("button").click();
          const removed =
            !first.isConnected && document.querySelectorAll("tr").length === 1;
          app.clear();
          await new Promise((resolve) => setTimeout(resolve, 50));
          const after = document.querySelectorAll("tr").length;
          const cleaned = app.cleaned;
          return {
            before,
            during,
            after,
            literal,
            literalText,
            cancelled,
            selected,
            swapped,
            text,
            safe,
            removed,
            cleaned,
          };
        });
        assert.deepEqual(
          result,
          {
            before: 0,
            during: 2,
            after: 0,
            literal: "one\r\ntwo\0three",
            literalText: [buttonText, "\nfirst line", "\r\0", ""],
            cancelled: true,
            selected: true,
            swapped: true,
            text: 'two <img src=x onerror="throw 1"> & "quoted"',
            safe: true,
            removed: true,
            cleaned: 2,
          },
          name,
        );
        assert.deepEqual(errors, [], name);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});
