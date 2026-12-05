import { closeChromiumRenderer, renderPanel } from "../../render.js";

export default async function Page() {
  const renderer = process.env.HYDRO_TEST_RENDERER;
  const chromiumEntry = process.env.HYDRO_CHROMIUM_ENTRY;
  try {
    const markup = await renderPanel("Next & Hydro", renderer, chromiumEntry);
    return (
      <main>
        <h1>Bausteine SSR</h1>
        <div dangerouslySetInnerHTML={{ __html: markup }} />
      </main>
    );
  } finally {
    if (renderer === "chromium") await closeChromiumRenderer(chromiumEntry);
  }
}
