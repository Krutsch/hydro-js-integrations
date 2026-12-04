const { createPanel } = await import("../../../shared/panel.js");

export default function Page() {
  return (
    <main>
      <h1>Bausteine SSR</h1>
      {createPanel()}
    </main>
  );
}
