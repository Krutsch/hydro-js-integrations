import { html, internals, render } from "hydro-js";
import * as hydro from "hydro-js";
import { adaptComponent } from "./adapt.js";
const unmounts = new WeakMap();
function supportsHydration(library) {
    return "hydrate" in library && typeof library.hydrate === "function";
}
function hasBindings(node) {
    if ((node.nodeType === 1 || node.nodeType === 3) &&
        internals.allNodeChanges.has(node)) {
        return true;
    }
    for (const child of node.childNodes) {
        if (hasBindings(child))
            return true;
    }
    return false;
}
function preserveIslandState(element, node) {
    const document = element.ownerDocument;
    const active = document.activeElement;
    const roots = node.nodeType === 1 ? [node] : node.children;
    let restoreFocus;
    function copyState(previous, next) {
        if (previous.localName !== next.localName ||
            previous.namespaceURI !== next.namespaceURI ||
            previous.id !== next.id ||
            previous.getAttribute("name") !== next.getAttribute("name")) {
            return;
        }
        let selection;
        const tag = previous.localName;
        if (tag === "input" || tag === "textarea") {
            const from = previous;
            const to = next;
            if (from.type !== to.type)
                return;
            if (from.type !== "file" && from.value !== from.defaultValue) {
                to.value = from.value;
            }
            if (tag === "input") {
                const input = from;
                const target = to;
                if (input.checked !== input.defaultChecked)
                    target.checked = input.checked;
                target.indeterminate = input.indeterminate;
            }
            if (from === active &&
                from.selectionStart !== null &&
                from.selectionEnd !== null) {
                selection = [
                    from.selectionStart,
                    from.selectionEnd,
                    from.selectionDirection ?? "none",
                ];
            }
        }
        else if (tag === "select") {
            const from = previous;
            const to = next;
            if (from.multiple === to.multiple &&
                from.options.length === to.options.length &&
                Array.from(from.options).every((option, index) => option.value === to.options[index].value)) {
                if (from.multiple) {
                    for (const [index, option] of Array.from(from.options).entries()) {
                        to.options[index].selected = option.selected;
                    }
                }
                else {
                    to.selectedIndex = from.selectedIndex;
                }
            }
        }
        else if (tag === "details") {
            next.open = previous.open;
        }
        if (previous === active) {
            restoreFocus = () => {
                if (document.activeElement && document.activeElement !== document.body)
                    return;
                const target = element.contains(previous) ? previous : next;
                if (!element.contains(target))
                    return;
                target.focus?.({ preventScroll: true });
                const control = target;
                if (selection && control.selectionStart !== null) {
                    control.setSelectionRange(...selection);
                }
            };
        }
        copyChildren(previous.children, next.children);
    }
    function copyChildren(previous, next) {
        for (let index = 0; index < Math.min(previous.length, next.length); index++) {
            copyState(previous[index], next[index]);
        }
    }
    copyChildren(element.children, roots);
    return restoreFocus;
}
function mountBoundTree(element, node) {
    const placeholder = element.ownerDocument.createTextNode("");
    element.replaceChildren(placeholder);
    return render(node, placeholder, false);
}
function renderTarget(element) {
    const first = element.firstChild;
    if (first &&
        !first.nextSibling &&
        (first.nodeType === 1 || first.nodeType === 3)) {
        return first;
    }
    const span = element.ownerDocument.createElement("span");
    span.style.display = "contents";
    const children = Array.from(element.childNodes);
    element.append(span);
    for (const child of children) {
        if (element.isConnected && typeof span.moveBefore === "function") {
            span.moveBefore(child, null);
        }
        else {
            span.append(child);
        }
    }
    return span;
}
export default (element) => async (Component, props, { default: children, ...slotted }) => {
    if (!element.hasAttribute("ssr"))
        return;
    const node = adaptComponent({
        Component,
        props,
        children,
        slotted,
        document: element.ownerDocument,
        html,
        createSlot: (name, value) => html `<astro-slot name="${name}"
          >${value}</astro-slot
        >`,
    });
    const previousUnmount = unmounts.get(element);
    let adopted = false;
    const attach = supportsHydration(hydro) ? hydro.hydrate : undefined;
    if (attach && !previousUnmount && element.hasChildNodes()) {
        try {
            unmounts.set(element, attach(node, element));
            adopted = true;
        }
        catch (error) {
            if (!(error instanceof Error) || error.name !== "HydrationMismatchError")
                throw error;
            console.warn(`[hydro-js] ${error.message}; remounting the Astro island.`);
        }
    }
    if (!adopted) {
        const restoreFocus = preserveIslandState(element, node);
        if (attach || hasBindings(node)) {
            previousUnmount?.();
            unmounts.set(element, mountBoundTree(element, node));
        }
        else {
            const target = renderTarget(element);
            const unmount = render(node, target, false);
            if (target.parentNode !== element || target === node) {
                unmounts.set(element, unmount);
            }
            else if (!previousUnmount) {
                unmounts.set(element, () => target.remove());
            }
        }
        restoreFocus?.();
    }
    if (!previousUnmount) {
        element.addEventListener("astro:unmount", () => {
            unmounts.get(element)?.();
            unmounts.delete(element);
        }, { once: true });
    }
};
