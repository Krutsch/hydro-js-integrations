import { setTimeout as delay } from "node:timers/promises";
function isHttpUrl(url) {
    return ((url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password);
}
export async function createChromiumRenderer({ entry, allowedOrigins = [], launchOptions, timeoutMs = 10_000, }) {
    const moduleUrl = new URL(entry);
    if (!isHttpUrl(moduleUrl)) {
        throw new TypeError("Chromium renderer entry must be an HTTP(S) module URL without credentials");
    }
    const origins = new Set([moduleUrl.origin]);
    for (const value of allowedOrigins) {
        const url = new URL(value);
        if (!isHttpUrl(url) || url.href !== `${url.origin}/`) {
            throw new TypeError("Chromium renderer allowedOrigins must contain HTTP(S) origins");
        }
        origins.add(url.origin);
    }
    if (!Number.isInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > 2_147_483_647) {
        throw new RangeError("Chromium renderer timeoutMs is out of range");
    }
    const documentUrl = new URL("/.hydro-ssr", moduleUrl).href;
    const { chromium } = await import("playwright");
    const browser = await chromium.launch(launchOptions);
    return {
        async render(input) {
            const context = await browser.newContext({ serviceWorkers: "block" });
            const timeout = new AbortController();
            const renderPage = async () => {
                await context.route("**/*", async (route) => {
                    try {
                        const url = new URL(route.request().url());
                        if (!isHttpUrl(url) || !origins.has(url.origin)) {
                            await route.abort("blockedbyclient");
                            return;
                        }
                        const response = await route.fetch({
                            maxRedirects: 0,
                            timeout: timeoutMs,
                        });
                        try {
                            if (response.status() >= 300 &&
                                response.status() < 400 &&
                                response.headers().location) {
                                await route.abort("blockedbyclient");
                            }
                            else {
                                await route.fulfill({ response });
                            }
                        }
                        finally {
                            await response.dispose();
                        }
                    }
                    catch {
                        await route.abort().catch(() => { });
                    }
                });
                await context.routeWebSocket(/.*/, (websocket) => websocket.close());
                const page = await context.newPage();
                await page.route((url) => url.href === documentUrl, (route) => route.fulfill({
                    contentType: "text/html; charset=utf-8",
                    body: "<!doctype html><html><head></head><body></body></html>",
                }), { times: 1 });
                await page.goto(documentUrl);
                await page.evaluate(() => {
                    Object.defineProperty(navigator, "userAgent", {
                        configurable: true,
                        value: `${navigator.userAgent} HydroSSR/Node.js`,
                    });
                });
                // An import() inside an evaluate callback is rewritten by Vite SSR and Turbopack
                // before Playwright serializes it, so the entry is imported as an expression.
                const entryModule = await page.evaluateHandle(`import(${JSON.stringify(moduleUrl.href)})`);
                return page.evaluate(async ({ entryModule, input }) => {
                    const render = entryModule.default;
                    if (typeof render !== "function") {
                        throw new TypeError("Chromium entry must default-export a render function");
                    }
                    await render(input);
                    const root = document.documentElement;
                    return (root.getHTML?.({ serializableShadowRoots: true }) ??
                        root.innerHTML);
                }, { entryModule, input });
            };
            try {
                return await Promise.race([
                    renderPage(),
                    delay(timeoutMs, undefined, { signal: timeout.signal }).then(() => {
                        throw new Error(`Chromium render timed out after ${timeoutMs} ms`);
                    }),
                ]);
            }
            finally {
                timeout.abort();
                await context.close();
            }
        },
        close: () => browser.close(),
    };
}
