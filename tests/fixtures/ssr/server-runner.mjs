import { renderPanel } from "./render.js";

const [, , renderer, content] = process.argv;
const panel = await renderPanel(content, renderer);
process.stdout.write(
  `<!doctype html><html lang="en"><head><title>Bausteine SSR</title></head><body><main><h1>Bausteine SSR</h1>${panel}</main></body></html>`,
);
