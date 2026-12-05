import createWebComponent from "bausteine";
import { html, isServerSide, onMount, reactive } from "hydro-js";

export function registerPanel() {
  if (document.defaultView.customElements.get("bau-ssr-panel")) return;

  createWebComponent("bau-ssr-panel", ({ root, onProjected }) => {
    const status = reactive("");
    const filtered = new Set();
    const control = html`<label hidden>
      <span>Filter notes</span>
      <input
        type="search"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
      />
    </label>`;
    const input = control.querySelector("input");

    function clearFilter() {
      for (const note of filtered) note.hidden = false;
      filtered.clear();
    }

    function update() {
      clearFilter();
      const query = input.value.trim().toLowerCase();
      const slot = root.querySelector('slot[name="body"]');
      const notes = Array.from(slot.children).filter((note) => !note.hidden);
      for (const note of notes) {
        if (!note.textContent.toLowerCase().includes(query)) {
          note.hidden = true;
          filtered.add(note);
        }
      }
      status(`Showing ${notes.length - filtered.size} of ${notes.length}`);
    }

    onMount(() => {
      control.hidden = false;
      input.addEventListener("input", update);
      return () => input.removeEventListener("input", update);
    }, control);

    onProjected(() => {
      update();
      if (isServerSide()) return;
      const slot = root.querySelector('slot[name="body"]');
      slot.addEventListener("slotchange", update);
      return () => {
        slot.removeEventListener("slotchange", update);
        clearFilter();
      };
    });

    const disclosure = html`
      <details>
        <summary>Review notes</summary>
        ${control}
        <p role="status">${status}</p>
        <slot name="body"></slot>
      </details>
    `;
    if (root.querySelector(":scope > details[open]:not([slot])")) {
      disclosure.setAttribute("open", "");
    }
    return disclosure;
  });
}

export function createPanel(content) {
  registerPanel();

  return html`
    <bau-ssr-panel
      data-user-agent="${document.defaultView.navigator.userAgent}"
    >
      <p slot="body">${document.createTextNode(content)}</p>
      <p slot="body">Review the deployment checklist.</p>
    </bau-ssr-panel>
  `;
}
