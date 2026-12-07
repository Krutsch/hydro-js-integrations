import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createServerRenderer } from "hydro-js-integrations/server";

const entry = `
import { h, onMount, reactive, render, setGlobalSchedule } from "./hydro.js";

export default async ({ label, mode, origin }) => {
  if (!navigator.userAgent.includes("Chrome/")) throw new Error("Expected Chromium");
  if (localStorage.getItem("request") !== null || document.cookie !== "") {
    throw new Error("Previous request leaked into this context");
  }
  localStorage.setItem("request", label);
  document.cookie = "request=" + label;
  if (mode === "error") throw new Error("SSR entry failed");
  if (mode === "stall") await new Promise(() => {});
  if (mode === "transport-error") {
    await fetch("/unavailable").catch(() => { document.body.textContent = "Request failed"; });
    return;
  }
  if (mode === "network") {
    for (const [name, url] of [["remote", origin + "/data"], ["redirect", "/redirect"]]) {
      const result = await fetch(url).then((response) => response.text(), () => "blocked");
      document.body.setAttribute("data-" + name, result);
      const status = document.createElement("p");
      status.textContent = name + ":" + result;
      document.body.append(status);
    }
    return;
  }

  setGlobalSchedule(false);
  document.title = label;
  const state = reactive("before");
  const article = h("article", { "data-label": state }, state);
  onMount(() => { throw new Error("Client-only setup ran during SSR"); }, article);
  render(article, undefined, false);
  state(label);

  const host = document.createElement("section");
  host.attachShadow({ mode: "open", serializable: true }).append(h("span", null, "<&>"));
  document.body.append(host);
};
`;

const timeoutMs = 5_000;
let server;
let renderer;
let remoteServer;
let remoteOrigin;
let remoteRequests = 0;

before(async () => {
  remoteServer = createServer((_request, response) => {
    remoteRequests++;
    response.writeHead(200, { "Access-Control-Allow-Origin": "*" });
    response.end("allowed");
  });
  remoteServer.listen(0, "127.0.0.1");
  await once(remoteServer, "listening");
  remoteOrigin = `http://127.0.0.1:${remoteServer.address().port}`;
  const hydroURL = new URL(import.meta.resolve("hydro-js"));
  const [hydro, reactivity] = await Promise.all([
    readFile(hydroURL),
    readFile(new URL("reactivity.js", hydroURL)),
  ]);
  const modules = new Map([
    ["/render.js", entry],
    ["/hydro.js", hydro],
    ["/reactivity.js", reactivity],
  ]);
  server = createServer((request, response) => {
    if (request.url === "/unavailable") return request.socket.destroy();
    if (request.url === "/redirect") {
      response.writeHead(302, { Location: `${remoteOrigin}/data` }).end();
      return;
    }
    const module = modules.get(request.url);
    response.writeHead(module === undefined ? 404 : 200, {
      "Content-Type": "text/javascript",
    });
    response.end(module);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  renderer = await createServerRenderer({
    renderer: "chromium",
    rendererOptions: {
      entry: `http://127.0.0.1:${server.address().port}/render.js`,
      timeoutMs,
    },
  });
});

after(async () => {
  try {
    await renderer?.close();
  } finally {
    await Promise.all(
      [server, remoteServer].map((server) => {
        if (!server?.listening) return;
        return new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }),
    );
  }
});

function assertMarkup(markup, label) {
  assert.ok(markup.startsWith(`<head><title>${label}</title></head><body>`));
  assert.ok(
    markup.includes(`<article data-label="${label}">${label}</article>`),
  );
  assert.match(
    markup,
    /<template shadowrootmode="open"[^>]*><span>&lt;&amp;&gt;<\/span><\/template>/,
  );
}

test("Chromium renders reactive markup and shadow roots in isolated contexts", async () => {
  const [first, second] = await Promise.all([
    renderer.render({ label: "first" }),
    renderer.render({ label: "second" }),
  ]);
  assertMarkup(first, "first");
  assertMarkup(second, "second");
  assert.doesNotMatch(first, /second/);
  assert.doesNotMatch(second, /first/);
});

test("Chromium only requests configured origins and does not follow redirects", async () => {
  const input = { mode: "network", origin: remoteOrigin };
  const blocked = await renderer.render(input);
  assert.match(blocked, /<p>remote:blocked<\/p><p>redirect:blocked<\/p>/);
  assert.equal(remoteRequests, 0);

  const entry = `http://127.0.0.1:${server.address().port}/render.js`;
  const allowed = await createServerRenderer({
    renderer: "chromium",
    rendererOptions: { entry, timeoutMs, allowedOrigins: [remoteOrigin] },
  });
  try {
    const markup = await allowed.render(input);
    assert.match(markup, /<p>remote:allowed<\/p><p>redirect:blocked<\/p>/);
    assert.equal(remoteRequests, 1);
  } finally {
    await allowed.close();
  }
  await assert.rejects(
    createServerRenderer({
      renderer: "chromium",
      rendererOptions: { entry, allowedOrigins: [`${remoteOrigin}/data`] },
    }),
    /allowedOrigins must contain HTTP\(S\) origins/,
  );
});

test(
  "Chromium remains usable after a failed or timed-out render",
  { timeout: 20_000 },
  async () => {
    await assert.rejects(
      renderer.render({ label: "error", mode: "error" }),
      /SSR entry failed/,
    );
    await assert.rejects(
      renderer.render({ label: "stall", mode: "stall" }),
      /Chromium render timed out/,
    );
    assert.match(
      await renderer.render({ mode: "transport-error" }),
      /<body>Request failed<\/body>/,
    );
    assertMarkup(await renderer.render({ label: "recovered" }), "recovered");
  },
);
