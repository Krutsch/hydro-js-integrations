import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compileSSR } from "hydro-js-integrations/compiler";
import hydroJS from "hydro-js-integrations/vite";
import { chromium } from "playwright";
import { build } from "vite";
import { serveChromiumEntry } from "./fixtures/ssr/chromium-server.mjs";
import { assertPage, renderers } from "./ssr-assertions.mjs";

const fixtures = new URL("./fixtures/ssr/", import.meta.url);
let browser;
let chromiumEntry;
let entry;
const scripts = new Map();
const shellModule = compileSSR(
  `
  export function Heading(h, title) {
    return h("h1", { "data-compiled-shell": "" }, title);
  }
`,
  { entries: ["Heading"] },
);
const { Heading } = await import(
  `data:text/javascript,${encodeURIComponent(shellModule)}`
);
const shell = Heading("Server shell & notes");

before(async () => {
  const result = await build({
    configFile: false,
    plugins: [hydroJS()],
    logLevel: "silent",
    build: {
      write: false,
      rolldownOptions: {
        input: fileURLToPath(new URL("vite-client.jsx", fixtures)),
      },
    },
  });
  for (const { output } of Array.isArray(result) ? result : [result]) {
    for (const chunk of output) {
      if (chunk.type !== "chunk") continue;
      scripts.set(`/${chunk.fileName}`, chunk.code);
      if (chunk.isEntry) entry = `/${chunk.fileName}`;
    }
  }
  assert.ok(entry, "Missing browser entry chunk");
  browser = await chromium.launch();
  chromiumEntry = await serveChromiumEntry();
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    await chromiumEntry?.close();
  }
});

for (const renderer of renderers) {
  test(
    `Bausteine preserves ${renderer} disclosure state and cleans up on disconnect`,
    {
      timeout: 20_000,
    },
    async () => {
      const runner = fileURLToPath(new URL("server-runner.mjs", fixtures));
      const content = "Discuss the release notes.";
      const { stdout } = await promisify(execFile)(process.execPath, [
        runner,
        renderer,
        content,
        chromiumEntry.entry,
      ]);
      assertPage(stdout, content, renderer);

      const context = await browser.newContext();
      const client = Promise.withResolvers();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(5_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("http://panel.test/**", async (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname === "/") {
            return route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: stdout.replace(
                "</body>",
                `${shell}<script type="module" src="${entry}"></script></body>`,
              ),
            });
          }
          if (!scripts.has(pathname)) return route.fulfill({ status: 404 });
          await client.promise;
          return route.fulfill({
            contentType: "text/javascript",
            body: scripts.get(pathname),
          });
        });

        await page.goto("http://panel.test/", { waitUntil: "commit" });
        const heading = page.locator("[data-compiled-shell]");
        const staticNode = await heading.elementHandle();
        assert.equal(await heading.textContent(), "Server shell & notes");
        const panel = page.locator("bau-ssr-panel");
        const disclosure = panel.locator("details");
        const search = panel.getByRole("searchbox", { name: "Filter notes" });
        const notes = panel.locator('slot[name="body"] > p:visible');
        const waitForStatus = (text) =>
          panel.getByRole("status").getByText(text, { exact: true }).waitFor();

        await disclosure.locator("summary").click();
        assert.notEqual(await disclosure.getAttribute("open"), null);
        client.resolve();
        await panel.locator("label:not([hidden]) > input").waitFor({
          state: "attached",
        });
        assert.notEqual(
          await disclosure.getAttribute("open"),
          null,
          "Client upgrade must not close the native disclosure",
        );
        await search.fill("DEPLOYMENT");
        await waitForStatus("Showing 1 of 2");
        assert.deepEqual(await notes.allTextContents(), [
          "Review the deployment checklist.",
        ]);

        await panel.evaluate((host) => {
          const note = document.createElement("p");
          note.slot = "body";
          note.textContent = "Confirm the deployment time.";
          host.append(note);
        });
        await waitForStatus("Showing 2 of 3");
        assert.equal(await notes.count(), 2);

        const cleaned = await panel.evaluate((host) => {
          const input = host.querySelector('input[type="search"]');
          const slot = host.querySelector('slot[name="body"]');
          const notes = Array.from(slot.children);
          host.remove();
          input.value = "no matches";
          input.dispatchEvent(new Event("input"));
          slot.dispatchEvent(new Event("slotchange"));
          const cleaned = notes.every((note) => !note.hidden);
          document.querySelector("main").append(host);
          return cleaned;
        });
        assert.ok(
          cleaned,
          "Disconnect must clear owned hidden state and remove listeners",
        );

        if ((await disclosure.getAttribute("open")) === null) {
          await disclosure.locator("summary").click();
        }
        await search.fill("release");
        await waitForStatus("Showing 1 of 3");
        assert.deepEqual(await notes.allTextContents(), [content]);
        assert.ok(
          await heading.evaluate(
            (node, original) => node === original,
            staticNode,
          ),
        );
        assert.deepEqual(errors, []);
      } finally {
        client.resolve();
        await context.close();
      }
    },
  );
}
