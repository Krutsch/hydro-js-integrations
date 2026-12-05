import type { ChromiumRendererOptions, ServerRenderer } from "./server.js";
export declare function createChromiumRenderer<Input>({ entry, allowedOrigins, launchOptions, timeoutMs, }: ChromiumRendererOptions): Promise<ServerRenderer<Input>>;
