# Integrations Documentation

## Getting started

```sh
npm i hydro-js-integrations
```

This package exposes three integration entry points:

- `hydro-js-integrations/server` for server-side DOM setup and serialization.
- `hydro-js-integrations/vite` for JSX transform setup in Vite.
- `hydro-js-integrations/astro` for Astro renderer registration.

## Development

```sh
npm ci
npm test
npm run typecheck
```

`npm test` (or `npm t`) builds the package, runs the package tests once, and exits.
It also runs the SSR checks for Vite, Astro, and Next.js against the local build.
With Deno 2.9+ installed, run `npm run test:deno` for the Hono and Fresh checks.

All five check Bausteine's projected notes and the count initialized by
`onProjected` with both `happy-dom` and `jsdom`. The tests live in this
repository and do not require the showcases or the old demo checkouts.

Run `npx playwright install chromium` once, then `npm run test:browser` to
verify that Chromium upgrades HTML from both renderers without closing an open
disclosure, filters the notes, updates when a note is added, and cleans up on
disconnect and reconnect.

## Examples

The standalone [Hydro SSR Examples](hydro-js-ssr-examples/README.md) project
contains runnable showcases for Vite, Astro, Next.js, Deno + Hono, and Fresh.
All five demonstrate one shared Bausteine web component using the published
package. See its README for startup commands.

## Vite

> vite.config.ts

```js
import hydroJS from "hydro-js-integrations/vite";

...
  plugins: [hydroJS()],
...
```

The Vite integration also accepts a server renderer option:

```js
plugins: [hydroJS({ renderer: "jsdom" })];
```

The default renderer is `happy-dom`.

## Astro

Add the integration to your Astro config:

> astro.config.ts

```js
import hydroJS from "hydro-js-integrations/astro";

...
integrations: [hydroJS()],
...
```

You can pass the same renderer option through the Astro integration:

```js
integrations: [hydroJS({ renderer: "jsdom" })];
```

## Server (Deno + Hono example)

- Server rendering uses `happy-dom` by default, or `jsdom` when configured.
- `getLibrary()` initializes the DOM and imports `hydro-js`. Repeated calls reuse the current DOM, so split SSR chunks can call it safely.
- Pass renderer options to the first `getLibrary(options)` call. Renderer configuration is locked after Hydro initializes.
- Use `withServerDOM(options, callback)` for request rendering. It queues overlapping sessions, resets one Hydro-bound DOM between requests, and restores previous globals even when rendering fails.
- Session resets clear the renderer's entire cookie jar, including HTTP-only and path-scoped cookies. A jsdom cookie jar supplied in renderer options must not be shared with other consumers.
- Server renders created through Hydro's `render()` are disposed before the next session resets the DOM. Keep application-owned timers, listeners, and other resources in the request callback's own cleanup path.
- The callback context is the authoritative request interface: use `context.serializeRoot()` and `context.serialize(element)` so serialization stays bound to that session's DOM. Top-level serializers remain compatibility helpers for the active global DOM.
- `renderRootToString()` serializes the document's `<head>` and `<body>` content.
- `renderToString(element)` serializes an element's child HTML. Wrap content in a container when you need a specific root element in the output.

### Renderer options

```js
import { setRenderer, getLibrary } from "hydro-js-integrations/server";

setRenderer("jsdom");
const { html, render } = await getLibrary([
  "<!doctype html><html><head></head><body></body></html>",
  { url: "https://example.test/" },
]);
```

### Isolated request rendering

```js
import { withServerDOM } from "hydro-js-integrations/server";

const output = await withServerDOM(
  {},
  ({ document, library, serializeRoot }) => {
    const { html, render } = library;
    render(html`<main>Server content</main>`, document.body, false);
    return serializeRoot();
  },
);
```

`window` and `document` are process globals required by hydro-js. The callback queue prevents concurrent requests from replacing those globals while another render is active. Renderer and renderer options are locked after the first Hydro import because hydro-js caches DOM-bound parsers and selectors. Keep network and database work outside the callback when possible.

The [Deno + Hono example](hydro-js-ssr-examples/apps/deno/server.ts) uses
`withServerDOM()` to render a Bausteine element for each request. Import and
register custom elements after initializing the server DOM, before rendering.

## Next.js

Add `happy-dom` and `jsdom` to `serverExternalPackages` in your Next.js config so they stay server-only:

> next.config.ts

```js
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["happy-dom", "jsdom"],
};

export default nextConfig;
```

Create a component – a plain function that receives hydro-js and returns a DOM Element:

> components/counter.ts

```js
export function createCounter({ html, reactive }: typeof import("hydro-js")) {
  const count = reactive(0);

  return html`
    <div>
      <button onclick=${() => count((val) => val + 1)}>
        count is ${count}
      </button>
    </div>
  `;
}
```

Create a generic `"use client"` island wrapper that hydrates any component on the client:

> components/HydroIsland.tsx

```jsx
"use client";

import { useRef, useEffect } from "react";

export default function HydroIsland({ ssrHtml, component }) {
  const ref = useRef(null);

  useEffect(() => {
    async function hydrate() {
      const hydro = await import("hydro-js");
      const factory = (await import(`./${component}`))[
        `create${component[0].toUpperCase() + component.slice(1)}`
      ];

      if (!ref.current) return;

      ref.current.innerHTML = "";
      hydro.render(factory(hydro), ref.current);
    }
    hydrate();
  }, [component]);

  return <div ref={ref} dangerouslySetInnerHTML={{ __html: ssrHtml }} />;
}
```

Use it in a Server Component – SSR happens via `getLibrary()` + `renderToString()`:

> app/page.tsx

```jsx
import HydroIsland from "@/components/HydroIsland";
import { getLibrary, renderToString } from "hydro-js-integrations/server";
import { createCounter } from "@/components/counter";

function ssrRender(html, node) {
  return renderToString(html`<div>${node}</div>`);
}

export default async function Home() {
  const hydro = await getLibrary();

  return (
    <HydroIsland
      component="counter"
      ssrHtml={ssrRender(hydro.html, createCounter(hydro))}
    />
  );
}
```

The [Next.js example](hydro-js-ssr-examples/apps/next/app/page.jsx) shows the shared
Bausteine element in an App Router server component.

## Fresh

The [Fresh example](hydro-js-ssr-examples/apps/fresh/server.ts) uses Preact for
the page shell and `withServerDOM()` for the Bausteine fragment. It does not
need a separate Happy DOM setup.
