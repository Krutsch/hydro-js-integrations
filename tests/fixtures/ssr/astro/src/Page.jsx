const { createPanel } = await import("../../panel.js");

export default function Page({ content }) {
  return (
    <main>
      <h1>Bausteine SSR</h1>
      <label>
        Draft title
        <input
          type="text"
          oninput={(event) =>
            event.currentTarget.setAttribute("data-edited", "")
          }
        />
      </label>
      {createPanel(content)}
    </main>
  );
}
