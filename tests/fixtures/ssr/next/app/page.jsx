import { renderPanel } from "../../render.js";

export default async function Page() {
  const renderer =
    process.env.HYDRO_TEST_RENDERER === "jsdom" ? "jsdom" : "happy-dom";
  const markup = await renderPanel("Next & Hydro", renderer);
  return (
    <main>
      <h1>Bausteine SSR</h1>
      <div dangerouslySetInnerHTML={{ __html: markup }} />
    </main>
  );
}
