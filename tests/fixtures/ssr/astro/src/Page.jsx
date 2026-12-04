const { createPanel } = await import("../../panel.js");

export default function Page({ content }) {
  return (
    <main>
      <h1>Bausteine SSR</h1>
      {createPanel(content)}
    </main>
  );
}
