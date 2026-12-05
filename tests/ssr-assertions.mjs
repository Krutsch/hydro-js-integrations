import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { JSDOM } from "jsdom";

export const domRenderers = ["happy-dom", "jsdom", "linkedom"];
export const renderers = [...domRenderers, "compiler", "chromium"];

const userAgents = {
  "happy-dom": /\bHappyDOM\//,
  jsdom: /\bjsdom\//,
  // LinkeDOM hard-codes this Chrome 88 user agent.
  linkedom:
    /^Mozilla\/5\.0 \(X11; Linux x86_64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/88\.0\.4324\.150 Safari\/537\.36$/,
  compiler: /^hydro-js-integrations\/compiler$/,
  chromium: /\bHeadlessChrome\/.+ HydroSSR\/Node\.js$/,
};

export function assertPage(markup, content, renderer) {
  assert.match(markup, /^<!doctype html>/i);
  const document = JSDOM.fragment(markup);
  assert.equal(document.querySelector("main h1")?.textContent, "Bausteine SSR");
  assert.equal(document.querySelectorAll("bau-ssr-panel").length, 1);

  const userAgent = document
    .querySelector("bau-ssr-panel")
    ?.getAttribute("data-user-agent");
  assert.ok(
    Object.hasOwn(userAgents, renderer),
    `Unknown renderer ${renderer}`,
  );
  assert.match(
    userAgent ?? "",
    userAgents[renderer],
    `Expected the HTML to be rendered by ${renderer}`,
  );

  const disclosure = document.querySelector("main bau-ssr-panel > details");
  assert.ok(disclosure, "Bausteine did not render the native disclosure");
  assert.equal(
    disclosure.querySelector("summary")?.textContent,
    "Review notes",
  );
  assert.equal(disclosure.hasAttribute("open"), false);
  const filter = disclosure.querySelector(
    'label[hidden] > input[type="search"]',
  );
  assert.ok(filter);
  assert.equal(filter.getAttribute("autocorrect"), "off");
  assert.equal(filter.getAttribute("autocapitalize"), "none");
  assert.equal(filter.getAttribute("spellcheck"), "false");
  assert.equal(
    disclosure.querySelector('[role="status"]')?.textContent,
    "Showing 2 of 2",
  );
  assert.deepEqual(
    Array.from(
      disclosure.querySelectorAll('slot[name="body"] > p[slot="body"]'),
      (note) => note.textContent,
    ),
    [content, "Review the deployment checklist."],
  );

  return document;
}

export async function assertRequests(request, renderer) {
  await Promise.all(
    ["First & Hydro", "Second <Hydro>"].map(async (content) => {
      const response = await request(`/?${new URLSearchParams({ content })}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/);
      assertPage(await response.text(), content, renderer);
    }),
  );
  const missing = await request("/missing");
  assert.equal(missing.status, 404);
  await missing.body?.cancel();
}

export async function assertViteResponses(renderPage, renderer, chromiumEntry) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/") {
      response.writeHead(404).end();
      return;
    }

    try {
      const markup = await renderPage(
        url.searchParams.get("content") ?? "",
        renderer,
        chromiumEntry,
      );
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(markup);
    } catch (error) {
      console.error(error);
      response.writeHead(500).end("SSR failed");
    }
  });

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    await assertRequests(
      (path) =>
        fetch(`http://127.0.0.1:${port}${path}`, {
          signal: AbortSignal.timeout(5_000),
        }),
      renderer,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
