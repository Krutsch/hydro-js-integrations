import {
  createServerRenderer,
  withServerDOM,
} from "hydro-js-integrations/server";
import { JSDOM } from "jsdom";
import { domRenderers } from "../../ssr-assertions.mjs";

const domRendererSet = new Set(domRenderers);
const chromiumRenderers = new Map();

async function getChromiumRenderer(entry, launchOptions) {
  if (!entry) throw new Error("A Chromium entry URL is required");
  let pending = chromiumRenderers.get(entry);
  if (!pending) {
    pending = createServerRenderer({
      renderer: "chromium",
      rendererOptions: { entry, launchOptions },
    });
    chromiumRenderers.set(entry, pending);
    pending.catch(() => chromiumRenderers.delete(entry));
  }
  return pending;
}

export async function closeChromiumRenderers() {
  const pending = Array.from(chromiumRenderers.values());
  chromiumRenderers.clear();
  const renderers = await Promise.allSettled(pending);
  const closes = await Promise.allSettled(
    renderers.flatMap((result) =>
      result.status === "fulfilled" ? [result.value.close()] : [],
    ),
  );
  const errors = [...renderers, ...closes]
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);
  if (errors.length) {
    throw new AggregateError(errors, "Failed to close Chromium renderers");
  }
}

export async function closeChromiumRenderer(entry) {
  const pending = chromiumRenderers.get(entry);
  if (!pending) return;
  chromiumRenderers.delete(entry);
  await (await pending).close();
}

export async function renderChromium(content, shell, entry, launchOptions) {
  const server = await getChromiumRenderer(entry, launchOptions);
  return server.render({ content, shell });
}

export async function renderPanel(
  content,
  renderer,
  chromiumEntry,
  chromiumLaunchOptions,
) {
  if (domRendererSet.has(renderer)) {
    return withServerDOM({ renderer }, async ({ document, serialize }) => {
      const { createPanel } = await import("./panel.js");
      document.body.append(createPanel(content));
      return serialize(document.body);
    });
  }
  if (renderer === "compiler") {
    const { Panel } = await import("./generated/panel.server.mjs");
    return Panel({ content });
  }
  if (renderer === "chromium") {
    const markup = await renderChromium(
      content,
      false,
      chromiumEntry,
      chromiumLaunchOptions,
    );
    return new JSDOM(markup).window.document.body.innerHTML;
  }
  throw new Error(`Unknown renderer: ${renderer}`);
}
