const script = await Deno.readTextFile(
  new URL("../dist/panel.js", import.meta.url),
);

export function servePanelScript() {
  return new Response(script, {
    headers: { "Content-Type": "text/javascript; charset=utf-8" },
  });
}
