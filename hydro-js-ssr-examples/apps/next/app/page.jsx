import { renderPanel } from "../../../shared/render.js";
import PanelClient from "./panel-client.jsx";

export default async function Page() {
  const markup = await renderPanel();
  return (
    <main>
      <h1>Bausteine SSR</h1>
      <div
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: markup }}
      />
      <PanelClient />
    </main>
  );
}
