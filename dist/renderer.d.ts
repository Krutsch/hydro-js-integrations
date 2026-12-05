import type { Renderer, RendererOptions } from "./server.js";
export type RendererWindow = typeof globalThis.window;
export type RendererSession = {
    window: RendererWindow;
    ready: Promise<void>;
    clearCookies: () => Promise<void>;
};
export declare function createRenderer(renderer: Renderer, options?: RendererOptions): Promise<RendererSession>;
