const adapters = {
    "happy-dom": {
        async create(options) {
            const { Window } = await import("happy-dom");
            const { default: WindowBrowserContext } = await import("happy-dom/lib/window/WindowBrowserContext.js");
            const window = new Window((options ?? {}));
            const context = new WindowBrowserContext(window).getBrowserContext();
            if (!context)
                throw new Error("Happy DOM browser context unavailable");
            return {
                window: window,
                clearCookies: async () => context.cookieContainer.clearCookies(),
                ready: (async () => {
                    window.document.write("");
                    await window.happyDOM.waitUntilComplete();
                })(),
            };
        },
    },
    jsdom: {
        async create(options) {
            const { JSDOM } = await import("jsdom");
            const dom = new JSDOM(...(options ?? []));
            return {
                window: dom.window,
                ready: Promise.resolve(),
                clearCookies: () => dom.cookieJar.removeAllCookies(),
            };
        },
    },
};
export function createRenderer(renderer, options) {
    const adapter = adapters[renderer];
    if (!adapter)
        throw new Error(`Unsupported renderer: ${renderer}`);
    return adapter.create(options);
}
