import type { Window } from "happy-dom";
import type { JSDOM } from "jsdom";
export type Renderer = "happy-dom" | "jsdom" | "linkedom";
export type RendererOptions = ConstructorParameters<typeof Window>[0] | ConstructorParameters<typeof JSDOM>;
export type ServerDOMOptions = {
    requireSerializableShadowRoots?: boolean;
} & ({
    renderer?: "jsdom";
    rendererOptions?: ConstructorParameters<typeof JSDOM>;
} | {
    renderer: "happy-dom";
    rendererOptions?: ConstructorParameters<typeof Window>[0];
} | {
    renderer: "linkedom";
    rendererOptions?: never;
});
export type ServerDOMContext = {
    window: typeof globalThis.window;
    document: Document;
    library: typeof import("hydro-js");
    serializeRoot: () => string;
    serialize: (elem: Element) => string;
};
export type ChromiumRendererOptions = {
    entry: string | URL;
    allowedOrigins?: readonly (string | URL)[];
    launchOptions?: object;
    timeoutMs?: number;
};
export type ServerRendererOptions<Input = unknown> = (ServerDOMOptions & {
    renderer: Renderer;
    render: (input: Input, context: ServerDOMContext) => void | Promise<void>;
}) | {
    renderer: "compiler";
    render: (input: Input) => string | AsyncIterable<string> | Promise<string>;
} | {
    renderer: "chromium";
    rendererOptions: ChromiumRendererOptions;
};
export type ServerRenderer<Input = unknown> = {
    render: (input: Input) => Promise<string>;
    close: () => Promise<void>;
};
declare function getLibrary(options?: RendererOptions): Promise<typeof import("hydro-js")>;
declare function withServerDOM<T>(options: ServerDOMOptions, callback: (context: ServerDOMContext) => T | Promise<T>): Promise<T>;
export type DOMFallbackIntrinsics = "h" | "h+template";
export declare function renderDOMComponent(load: () => Promise<Record<string, unknown>>, entry: string, props: Record<string, unknown>, engine?: Renderer, intrinsics?: DOMFallbackIntrinsics): Promise<string>;
export declare function createServerRenderer<Input = unknown>(options: ServerRendererOptions<Input>): Promise<ServerRenderer<Input>>;
declare function renderRootToString(): string;
declare function renderToString(elem: Element): string;
declare function setRenderer(newRenderer: Renderer): void;
declare function getRenderer(): Renderer;
export { getLibrary, getRenderer, renderRootToString, renderToString, setRenderer, withServerDOM, };
