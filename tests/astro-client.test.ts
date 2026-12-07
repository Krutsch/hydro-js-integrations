import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

function clearDomGlobals() {
  for (const key of [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "Text",
    "Comment",
    "Event",
  ]) {
    delete (globalThis as Record<string, unknown>)[key];
  }
}

async function loadHydrator() {
  vi.resetModules();
  clearDomGlobals();

  const domWindow = new Window() as any;
  domWindow.document.write("");
  await domWindow.happyDOM.waitUntilComplete();

  Object.assign(globalThis, {
    window: domWindow,
    document: domWindow.document,
    Node: domWindow.Node,
    Element: domWindow.Element,
    HTMLElement: domWindow.HTMLElement,
    Text: domWindow.Text,
    Comment: domWindow.Comment,
    Event: domWindow.Event,
  });

  return (await import("../src/astro/client")).default;
}

function createComponent(text: string) {
  return () => {
    const section = document.createElement("section");
    section.dataset.client = text;
    section.textContent = text;
    return section;
  };
}

function createHost() {
  const host = document.createElement("astro-island");
  document.body.append(host);
  return host;
}

afterEach(() => {
  clearDomGlobals();
});

describe("Astro client hydrator", () => {
  it("does nothing when the island is not marked as SSR", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();

    await createHydrator(host)(createComponent("Client"), {}, {});

    expect(host.innerHTML).toBe("");
  });

  it("replaces an incompatible SSR island root", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML = "<p>Server</p>";

    await createHydrator(host)(createComponent("Client"), {}, {});

    expect(host.querySelector('[data-client="Client"]')?.textContent).toBe(
      "Client",
    );
  });

  it("adopts an equivalent SSR root without moving its focused input", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    const markup = '<section><input value="Original"></section>';
    host.setAttribute("ssr", "");
    host.innerHTML = markup;
    const root = host.firstElementChild!;
    const input = host.querySelector("input")!;
    input.focus();
    input.value = "Edited before hydration";

    await createHydrator(host)(
      () => {
        const template = document.createElement("template");
        template.innerHTML = markup;
        return template.content.firstElementChild!;
      },
      {},
      {},
    );

    expect(host.firstElementChild).toBe(root);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Edited before hydration");
    host.dispatchEvent(new Event("astro:unmount"));
    expect(host.childNodes).toHaveLength(0);
  });

  it("keeps pre-hydration changes when the client installs an input handler", async () => {
    const createHydrator = await loadHydrator();
    const { h } = await import("hydro-js");
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML =
      '<details open><summary>Notes</summary><input value="Original"><input type="checkbox"></details>';
    const original = host.querySelector<HTMLInputElement>("input")!;
    original.value = "Edited";
    original.focus();
    original.setSelectionRange(1, 4);
    host.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked =
      true;
    const oninput = vi.fn();

    await createHydrator(host)(
      () =>
        h(
          "details",
          null,
          h("summary", null, "Notes"),
          h("input", { value: "Original", oninput }),
          h("input", { type: "checkbox" }),
        ),
      {},
      {},
    );

    const input = host.querySelector<HTMLInputElement>("input")!;
    expect(host.querySelector("details")?.open).toBe(true);
    expect(input).toBe(original);
    expect(
      host.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked,
    ).toBe(true);
    expect(input.value).toBe("Edited");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 4]);
    input.dispatchEvent(new Event("input"));
    expect(oninput).toHaveBeenCalledTimes(1);
  });

  it("installs reactive bindings even when the SSR output matches", async () => {
    const createHydrator = await loadHydrator();
    const library = await import("hydro-js");
    const { h, reactive, setGlobalSchedule, unset } = library;
    setGlobalSchedule(false);
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML = "<p>Original</p>";
    const original = host.firstElementChild;
    const text = reactive("Original");

    await createHydrator(host)(() => h("p", null, text), {}, {});
    text("Client update");

    expect(host.textContent).toBe("Client update");
    expect(host.firstElementChild).toBe(original);
    host.dispatchEvent(new Event("astro:unmount"));
    text("After unmount");
    expect(host.childNodes).toHaveLength(0);
    unset(text);
  });

  it("preserves edits across fragment roots on a late mismatch", async () => {
    const activate = await loadHydrator();
    const { h, reactive, setGlobalSchedule, unset } = await import("hydro-js");
    setGlobalSchedule(false);
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML =
      '<input name="a" value="A"> between <section><input name="b" value="B"><b>Stale</b></section>';
    const [first, second] = host.querySelectorAll("input");
    first.value = "First edit";
    second.value = "Second edit";
    second.focus();
    second.setSelectionRange(1, 4);
    const label = reactive("Ready");
    try {
      await activate(host)(
        () => {
          const fragment = document.createDocumentFragment();
          fragment.append(
            h("input", { name: "a", value: "A" }),
            " between ",
            h(
              "section",
              null,
              h("input", { name: "b", value: "B" }),
              h("b", null, label),
            ),
          );
          return fragment;
        },
        {},
        {},
      );
      const [a, b] = host.querySelectorAll("input");
      expect(b).not.toBe(second);
      expect([a.value, b.value]).toEqual(["First edit", "Second edit"]);
      expect(document.activeElement).toBe(b);
      expect([b.selectionStart, b.selectionEnd]).toEqual([1, 4]);
      label("Updated");
      expect(host.querySelector("b")?.textContent).toBe("Updated");
      host.dispatchEvent(new Event("astro:unmount"));
      expect(host.childNodes).toHaveLength(0);
    } finally {
      unset(label);
    }
  });

  it("activates two-way state and releases listeners on repeated activation", async () => {
    const createHydrator = await loadHydrator();
    const library = await import("hydro-js");
    const { html, reactive, getValue, unset, setGlobalSchedule } = library;
    setGlobalSchedule(false);
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML = '<input value="Original">';
    const original = host.querySelector("input")!;
    original.value = "Edited";
    original.focus();
    original.setSelectionRange(1, 4);
    const name = reactive("Original");
    const activate = createHydrator(host);
    const Component = () => html`<input two-way=${name} />`;
    try {
      await activate(Component, {}, {});
      const first = host.querySelector("input")!;
      expect(first.value).toBe("Edited");
      expect([first.selectionStart, first.selectionEnd]).toEqual([1, 4]);
      expect(first).toBe(original);
      expect(getValue(name)).toBe("Edited");
      first.value = "Typed";
      first.dispatchEvent(new Event("input"));
      expect(getValue(name)).toBe("Typed");
      await activate(Component, {}, {});
      first.value = "Detached";
      first.dispatchEvent(new Event("input"));
      expect(getValue(name)).toBe("Typed");
      const current = host.querySelector("input")!;
      current.value = "Current";
      current.dispatchEvent(new Event("input"));
      expect(getValue(name)).toBe("Current");
      host.dispatchEvent(new Event("astro:unmount"));
      expect(host.childNodes).toHaveLength(0);
    } finally {
      host.dispatchEvent(new Event("astro:unmount"));
      unset(name);
    }
  });

  it("passes default children and named slots into client renders", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    host.setAttribute("ssr", "");

    await createHydrator(host)(
      ({ children }: { children?: Node }) => {
        const section = document.createElement("section");
        if (children) section.append(children);
        return section;
      },
      {},
      { default: "Child", toolbar: "Tools" },
    );

    expect(host.querySelector("section")?.textContent).toBe("ChildTools");
    expect(host.querySelector('astro-slot[name="toolbar"]')?.textContent).toBe(
      "Tools",
    );
  });

  it("keeps the legacy static reuse path at a custom-element boundary", async () => {
    const activate = await loadHydrator();
    const { h } = await import("hydro-js");
    window.customElements.define(
      "hydro-static-panel",
      class extends HTMLElement {},
    );
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML = "<hydro-static-panel></hydro-static-panel>";
    const original = host.firstElementChild!;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await activate(host)(() => h("hydro-static-panel", null), {}, {});
      expect(host.firstElementChild).toBe(original);
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining(
          "registered custom elements require an adapter",
        ),
      );
      host.dispatchEvent(new Event("astro:unmount"));
      expect(host.childNodes).toHaveLength(0);
    } finally {
      warning.mockRestore();
    }
  });

  it("propagates setup errors that are not Hydro hydration mismatches", async () => {
    const createHydrator = await loadHydrator();
    const { onRender, setGlobalSchedule } = await import("hydro-js");
    setGlobalSchedule(false);
    const host = createHost();
    host.setAttribute("ssr", "");
    host.innerHTML = "<p>Server</p>";
    const error = new Error("Component setup failed");
    error.name = "HydrationMismatchError";
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        createHydrator(host)(
          () => {
            const node = document.createElement("p");
            node.textContent = "Server";
            onRender(() => {
              throw error;
            }, node);
            return node;
          },
          {},
          {},
        ),
      ).rejects.toBe(error);
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it("normalizes text component results before attaching slots", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    host.setAttribute("ssr", "");

    await createHydrator(host)(
      () => document.createTextNode("Text"),
      {},
      { toolbar: "Tools" },
    );

    expect(host.textContent).toContain("Text");
    expect(host.querySelector('astro-slot[name="toolbar"]')?.textContent).toBe(
      "Tools",
    );
  });

  it("preserves named slot keys during hydration", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    host.setAttribute("ssr", "");

    await createHydrator(host)(
      createComponent("Client"),
      {},
      {
        side_bar: "Side",
      },
    );

    expect(host.querySelector('astro-slot[name="side_bar"]')?.textContent).toBe(
      "Side",
    );
    expect(host.querySelector('astro-slot[name="sideBar"]')).toBeNull();
  });

  it("reuses the previous render target on repeated hydration", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    host.setAttribute("ssr", "");
    const hydrate = createHydrator(host);

    await hydrate(createComponent("First"), {}, {});
    await hydrate(createComponent("Second"), {}, {});

    expect(host.querySelector('[data-client="First"]')).toBeNull();
    expect(host.querySelector('[data-client="Second"]')?.textContent).toBe(
      "Second",
    );
    expect(host.querySelectorAll("[data-client]")).toHaveLength(1);
  });

  it("unmounts the client render when Astro dispatches astro:unmount", async () => {
    const createHydrator = await loadHydrator();
    const host = createHost();
    host.setAttribute("ssr", "");

    await createHydrator(host)(createComponent("Client"), {}, {});
    expect(host.querySelector('[data-client="Client"]')).not.toBeNull();
    host.dispatchEvent(new Event("astro:unmount"));

    expect(host.querySelector('[data-client="Client"]')).toBeNull();
  });
});
