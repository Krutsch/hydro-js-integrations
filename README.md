# Integrations Documentation

## Getting started

Integrations 2.2 requires `hydro-js@^2.3.1`. Upgrade Hydro alongside this
package if your project pins an older version.

```sh
npm i hydro-js@^2.3.1 hydro-js-integrations
```

This package exposes these integration entry points:

- `hydro-js-integrations/server` for server rendering and renderer selection.
- `hydro-js-integrations/compiler` for opt-in, DOM-free HTML generation at build time.
- `hydro-js-integrations/vite` for JSX transform setup in Vite.
- `hydro-js-integrations/astro` for Astro renderer registration.

## Development

Use a maintained Node release that satisfies [package.json](package.json) and
the development dependencies (for example, Node 22.23.4 or later in the 22.x
line). Install Deno 2.9+ and the Playwright Chromium binary for the full suite:

```sh
npm ci
npx playwright install chromium
npm test
```

`npm test` (or `npm t`) renders the same Bausteine panel with each of the five
renderers (Happy DOM, jsdom, LinkeDOM, the compiler, and Chromium) in Vite
(development and production builds), Astro, Next.js, Deno/Hono, Fresh, and the
`createServerRenderer()` server API. Every case checks that Bausteine projected
the slotted notes, rendered its status, and left the client-only filter hidden.
The compiler cannot run custom elements, so its fixture emits Bausteine SSR
markup statically; a parity test compares it with output from the real
component. `npm test` builds the package and generated fixtures once, runs the
test suites, and typechecks the package. The LinkeDOM check fails rather than
skips if the installed Hydro is too old.
The Deno test runner and examples grant access only to explicitly named
environment variables. Chromium tests pass the browser a sanitized environment.

`npm run build:test` builds the package and writes the compiled panel and
bundled Chromium entry to `tests/fixtures/ssr/generated/`. Each test suite can
also run by itself; its script builds these fixtures first.

Run `npm run test:browser` for Chromium SSR and browser upgrade checks. The SSR
tests use native Chromium to render reactive HTML in isolated contexts. The
upgrade checks load the server API output of all five renderers in Chromium and
verify that Bausteine adopts it without losing disclosure state.

## Examples

The standalone [example](example/README.md) project
contains runnable showcases for Vite, Astro, Next.js, Deno + Hono, and Fresh.
All five demonstrate one shared Bausteine web component using the published
package. See its README for startup commands.

## Select a server renderer

Starting in 2.0, `jsdom` replaces `happy-dom` as the default for DOM-backed
SSR in Vite, Astro, `getLibrary()`, and `withServerDOM()`. Select `happy-dom`
explicitly to keep using Happy DOM options or serializable native shadow roots.

Use `createServerRenderer({ renderer, ... })` from
`hydro-js-integrations/server` to select any of the five backends. This API
still requires an explicit `renderer`:

| `renderer`    | What to provide                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `"happy-dom"` | A DOM render callback and optional Happy DOM options.                                                           |
| `"jsdom"`     | A DOM render callback and optional JSDOM constructor arguments.                                                 |
| `"linkedom"`  | A DOM render callback. Requires Hydro 2.1 or later.                                                             |
| `"compiler"`  | A compiled function that returns HTML or an async iterable of HTML chunks.                                      |
| `"chromium"`  | `rendererOptions.entry`, a browser module URL, and optional `allowedOrigins`, `launchOptions`, and `timeoutMs`. |

```js
import { createServerRenderer } from "hydro-js-integrations/server";

const server = await createServerRenderer({
  renderer: "jsdom",
  render({ title }, { document, library }) {
    document.title = title;
    library.render(library.h("main", null, title), undefined, false);
  },
});

const contents = await server.render({ title: "Hydro SSR" });
await server.close();
```

The three local DOM backends take constructor options under `rendererOptions`
where supported. They serialize `<head>` and `<body>` after the callback
finishes, as does Chromium. The compiler adapter returns HTML unchanged and
collects chunks when given a streaming function. Reuse the renderer across
requests and call `close()` on shutdown;
only Chromium owns a separate process to close.

Use `withServerDOM()` directly when you need the Node-side DOM context or want
to serialize something other than the whole document. It, `setRenderer()`, and
the Vite and Astro renderer options accept the three local DOMs only.

For native Shadow DOM, use Happy DOM or Chromium and create roots with
`attachShadow({ mode: "open", serializable: true })`. The pinned jsdom and
LinkeDOM versions serialize light DOM only. Set
`requireSerializableShadowRoots: true` on `withServerDOM()` or on a local DOM
`createServerRenderer()` configuration to reject either backend before rendering.
The compiler can also emit a declarative shadow template without a DOM.

## Compiled SSR (Experimental)

Compile explicitly selected pure `h()` components into an ESM renderer:

```js
export function Greeting(h, props) {
  return h("main", { "data-page": props.page }, h("h1", null, props.title));
}
```

Use the compiler in your build script, not in the request handler:

```js
import { readFile, writeFile } from "node:fs/promises";
import { compileSSR } from "hydro-js-integrations/compiler";

const source = await readFile(
  new URL("./greeting.mjs", import.meta.url),
  "utf8",
);
const code = compileSSR(source, {
  entries: ["Greeting"],
  filename: "greeting.mjs",
});
await writeFile(new URL("./greeting.server.mjs", import.meta.url), code);
```

Import `Greeting` from the generated module and select `"compiler"` at runtime:

```js
import { createServerRenderer } from "hydro-js-integrations/server";
import { Greeting } from "./greeting.server.mjs";

const server = await createServerRenderer({
  renderer: "compiler",
  render: Greeting,
});
const html = await server.render({ page: "home", title: "Welcome" });
```

You can also call `Greeting(data)` directly. The generated module does not
import Hydro, a DOM backend, or the compiler. It does not hydrate on the client.

Selected functions and the components they call can have `const` bindings
followed by a single return. They can take `h` first and then plain data, as above, or import
`{ h }` (optionally aliased) from `hydro-js`. The compiler removes that import
from the generated module. The compiler accepts nested object destructuring,
pure module constants, template literals, logical and comparison expressions,
and named or default export aliases for named functions.

For JSX/TSX, first transpile to JavaScript using Hydro's classic `h` factory.
For example, with Vite 8's build tool in a build script:

```js
import { transformWithOxc } from "vite";

const filename = "greeting.tsx";
const tsx = await readFile(new URL(`./${filename}`, import.meta.url), "utf8");
const { code: js } = await transformWithOxc(tsx, filename, {
  jsx: { runtime: "classic", pragma: "h", pragmaFrag: "h" },
});
const code = compileSSR(js, { entries: ["Greeting"], filename });
```

For this form, the source imports `h` and exports a declaration such as
`function Greeting({ title }: { title: string }) { return <h1>{title}</h1>; }`.
Local components and synchronous compiled sibling imports can receive JSX props
and children. Destructure `children` from the props to render them; the array
preserves the original argument order and spreads. The compiler accepts property
reads, literal index reads such as `items[0]`, ternaries, array literals (which may nest), and
`.map((item, index) => ...)` as a child list, with or without a spread. It uses
indexed loops for dense arrays and builds a mapped array only when passing it to
a component. Lists outside conditionals append to the component's result
directly. Non-entry components that destructure plain props receive them as
positional arguments when a JSX call passes exactly those props in the same
order. Other calls go through an object-props wrapper, so props are still
evaluated in source order.

With an imported `h`, call local components as `h(Button, props)` (or use JSX).
When passing `h` as a function parameter, call them directly as `Button(h, props)`
instead. Pass `template` after `h` if the component declares it.

- Use any static element name: HTML (including `html`, `head`, `body`), SVG
  and MathML (with their case, such as `foreignObject`), and custom elements.
  `plaintext` is rejected. Void tags such as `img`, `input`, and `br` cannot
  have children. Use `h({ children: [...] })` or `h(h, null, ...children)` for
  fragments.
- HTML raw-text elements (`script`, `style`, `iframe`, `noembed`, `noframes`,
  `xmp`) accept only text children and emit them unescaped. If the combined
  text contains the element's end tag (or `<!--` in `script`), compilation or
  rendering fails, even when the token spans several children.
  `title` and `textarea` accept only text children, which are escaped. A
  leading newline in `pre`, `listing`, and `textarea` is preserved. A plain
  `h("template")` cannot have children; use the `template()` helper below.
  Raw-text children are trusted code: never pass user input to them.
- Text in SVG and MathML is escaped, including inside SVG `style`. Embedded
  HTML, such as the children of SVG `foreignObject`, follows HTML rules. Use a
  literal `encoding` value when embedding HTML in MathML `annotation-xml`.
  Keep namespace-sensitive markup with its parent when passing prerendered JSX
  children or composing compiled imports across namespaces.
- Strings, numbers, booleans, `null`, and `undefined` follow Hydro's text
  coercion. In particular, `false` renders as text; use an empty string or an
  empty child list when nothing should render.
- Static text and attribute literals that are otherwise Latin-1 (such as
  `Filter products…`, curly quotes, dashes, or emoji) emit characters above
  U+00FF as numeric references like `&#8230;`, which the HTML parser decodes to
  the same text. V8 stores a string holding any such character as two bytes per
  character, which slows flattening and UTF-8 encoding of the whole rendered
  page; this keeps it one-byte. Literals that contain letters, marks, or digits
  outside Latin-1 (for example CJK or Cyrillic text), raw-text elements, and
  runtime values are emitted unchanged.
- Static props and object spreads accept lowercase attribute names. On SVG
  and MathML elements they also accept the camelCase names the HTML parser
  adjusts (such as `viewBox`).
  Property names such as `className` or `tabIndex` are rejected. `class`,
  `data-*`, `aria-*`, and other attributes omit nullish values; reflected
  string properties such as `id`, `title`, and `option.value` stringify them.
  `style` takes a string emitted verbatim, while Hydro's DOM runtime normalizes
  it via CSSOM. Hydro's boolean attributes use truthiness and emit an empty
  value when present. `on*` props are omitted, not attached.
- `draggable` and `spellcheck` keep their explicit values, including `false`;
  `hidden` also preserves the distinct `"until-found"` state. The server JSX
  factory from `getLibrary()` and `withServerDOM()` matches this behavior for
  primitive props. When calling Hydro directly or using reactive attributes,
  use native attributes for these values until Hydro handles them itself.
- In the injected-`h` form, an optional `template` parameter immediately after `h` allows
  `template({ shadowrootmode: "open", shadowrootclonable: true }, ...children)`
  as the first child of a static custom-element host. It supports multiple
  shadow children and boolean shadow flags without executing a custom element.
  The DOM caller may supply a helper that appends the children to a template's
  `content`.

Use valid HTML nesting and trusted URLs: escaping text and quoted attributes
does not validate URL schemes. The subset excludes style and class objects
and special form property handling such as `input.value`; use
`input.defaultValue`, which serializes as the `value` attribute. For portability,
`input.type` must be lowercase; `button.type` must be `button`, `submit`, or
`reset`. `role`, `slot`, `<slot name>`, and `video.poster` must not be nullish
when supplied. Unsupported syntax fails compilation; unsupported values or keys
supplied via spreads fail rendering.

Dynamic component tags, reactive bindings, lifecycle hooks, and live custom
elements are outside the compiled subset. Use `withServerDOM()` to execute
those components with Hydro's runtime.

## Compiled client templates

`compileClient(source, { entries, filename? })` is an **async, opt-in build-time**
API exported from `hydro-js-integrations/compiler`. The generated modules use
Hydro's `createCompiledTemplate` and `bindCompiledValue` APIs.

```js
import { compileClient } from "hydro-js-integrations/compiler";

const code = await compileClient(
  `
  import { h } from "hydro-js";
  export function Label({ text, select }) {
    return h("a", { onclick: select }, text);
  }
`,
  { entries: ["Label"], filename: "label.js" },
);
```

As with `compileSSR`, lower JSX/TSX to JavaScript with the classic `h` factory
first. Write the returned module to the client build, or return it from a bundler
load/transform hook. Compilation itself belongs in Node/Deno, not the browser.
The existing Vite/Astro defaults are unchanged; this API does not implicitly
enable client compilation.

The compiler serializes static skeletons with the same HTML attribute and
escaping rules as `compileSSR`, except that it keeps characters above U+00FF
literal. Literal string children are inlined into the
template; text the HTML parser would change stays a runtime text binding. It
then verifies the HTML parser preserves the expected tree and emits direct node
paths and binding calls. Unlike SSR, events and reactive
values are retained. Hydro still owns reactivity, event properties, lifecycle
cleanup, row movement and removal. Each render gets new nodes; only an unbound
template is cached by the runtime. No rows are prerendered or reused across
unrelated data identities.

The initial subset is deliberately small: explicitly named synchronous
functions, an imported (optionally aliased) `h`, optional `const` statements,
and a final static intrinsic-element tree. Binding expressions support data
reads, primitives, conditionals and event callbacks. Text values must be
primitives or Hydro reactive values. Primitive text is never interpreted as
HTML. Supported props follow the SSR subset, plus `bind` and event callbacks.
SVG and MathML attributes must be static, because their DOM properties are
read-only; events, `data-*`, and `aria-*` may still be bound.
Native event properties follow `h()` semantics, including `return false`.

Dynamic tags/components, spreads, loops, adjacent text children, live custom
elements, unsupported form props and parser-repaired nesting are rejected.
Use ordinary Hydro for these cases; there is no silent fallback, hydration or
new list reconciler. Side effects in data getters are outside this pure-template
contract. Unsupported source reports its filename and location; runtime setup
errors clean up partially attached bindings and propagate.

Build the package and run `vitest run tests/compiler.test.ts
tests/client-compiler.test.ts` plus `node --test
tests/client-compiler.browser.mjs` for compiler parity, failure cases, strict
CSP, events, text escaping, reactive updates and keyed row identity.

## Opt in to compiled SSR from Vite or Astro

With `hydroJS()` configured, select exports from a server-side module import:

```js
import { Greeting } from "./greeting.tsx?hydro-ssr=Greeting";

const html = await Greeting({ title: "Welcome" });
```

Use comma-separated names for multiple exports or `?hydro-ssr=default` for a
named function exported as default. The transform runs after JSX lowering and
returns a function-level source map. Client imports with this query are rejected;
ordinary client and server imports keep their existing behavior.

Use `&fallback=dom` to allow a module outside the compiler subset to render via
the normal component in `withServerDOM()`. This is a module-level fallback on
unsupported syntax, not on parse errors or bad request data. Select explicitly
named exports rather than wildcard re-exports, and await the fallback result.
The fallback passes `h` and the optional shadow-template helper to local
functions declared with those parameters, just as the compiler accepts.
Synchronous compiled components can import sibling renderers with
`?hydro-ssr=Name` without a fallback. Allow trusted, pure data helpers explicitly
with `dataHelpers: { "./format.mjs": ["formatTitle"] }` in `compileSSR()` options
or the Vite/Astro integration config. Helper modules still run on the server.

In Astro, render the queried component normally for static HTML. Do not pass it
slots or a `client:*` directive. For an interactive island, keep a separate
normal Hydro component import and use the existing Astro client directive there.
Compiled shells have no hydration markers or state-transfer scripts.

### Stream a compiled entry

An `async function` compiles to an async generator. An awaited text child
flushes the preceding markup, then emits the escaped value in order:

```jsx
export async function Page({ title, detail }) {
  return (
    <main>
      <h1>{title}</h1>
      <p>{await detail}</p>
    </main>
  );
}
```

Pass the result to `Readable.from(Page(props))` for Node streaming, or iterate
it directly. Awaited attributes, awaited children in mapped lists or branches, and
async child components are not supported. Astro and `createServerRenderer()`
collect the stream into HTML. No injected scripts or out-of-order swaps are used.

## Vite

> vite.config.ts

```js
import hydroJS from "hydro-js-integrations/vite";

...
  plugins: [hydroJS()],
...
```

The Vite integration defaults to `jsdom`. To opt into another renderer:

```js
plugins: [hydroJS({ renderer: "happy-dom" })];
```

## Astro

The client adapter requires Hydro 2.3.1 or later and imports
`hydrate(candidate, container)` from the optional `hydro-js/hydrate` entry
for a matching plain HTML/JSX island.
Core owns binding, event, and lifecycle adoption; this package owns Astro
activation and `astro:unmount`. Existing elements, focused inputs, edits, and
selections survive matching activation, and two-way state starts from the live
controls.

A structural mismatch logs its location and uses a fallback for that island.
It preserves form state and focus between compatible elements at corresponding
sibling positions, ignoring intervening text and comments. Bound trees remount;
unbound trees retain the legacy static-reuse path. Custom elements, shadow
roots, templates, and pre-initialized `view()` trees use this fallback; their
own component adapters still own upgrade behavior. Repeated activation
disposes the previous activation before mounting the replacement, avoiding
duplicate bindings. Setup errors other than `HydrationMismatchError` propagate.

Compiled imports remain static-only and cannot use Astro `client:*` directives.
A separate normal runtime component can adopt equivalent compiled HTML through
Hydro directly; there is no compiler hydration manifest or automatic state
serialization.

Add the integration to your Astro config:

> astro.config.ts

```js
import hydroJS from "hydro-js-integrations/astro";

...
integrations: [hydroJS()],
...
```

Astro also defaults to `jsdom` and accepts the same renderer option:

```js
integrations: [hydroJS({ renderer: "happy-dom" })];
```

## Server (Deno + Hono example)

- Server rendering uses `jsdom` by default, or `happy-dom` or `linkedom` when configured.
- `getLibrary()` initializes the DOM and imports `hydro-js`. Repeated calls reuse the current DOM, so split SSR chunks can call it safely.
- Pass renderer options to the first `getLibrary(options)` call. Renderer configuration is locked after Hydro initializes.
- Use `withServerDOM(options, callback)` for request rendering. It queues overlapping sessions, resets one Hydro-bound DOM between requests, and restores previous globals even when rendering fails.
- For renderers with a cookie jar, session resets clear it, including HTTP-only and path-scoped cookies. A jsdom cookie jar supplied in renderer options must not be shared with other consumers.
- Server renders created through Hydro's `render()` are disposed before the next session resets the DOM. Keep application-owned timers, listeners, and other resources in the request callback's own cleanup path.
- The callback context is the authoritative request interface: use `context.serializeRoot()` and `context.serialize(element)` so serialization stays bound to that session's DOM. Top-level serializers remain compatibility helpers for the active global DOM.
- `renderRootToString()` serializes the document's `<head>` and `<body>` content.
- `renderToString(element)` serializes an element's child HTML. Wrap content in a container when you need a specific root element in the output.

### Renderer options

With the default `jsdom` renderer, pass a tuple of JSDOM constructor arguments:

```js
import { getLibrary } from "hydro-js-integrations/server";

const { html, render } = await getLibrary([
  "<!doctype html><html><head></head><body></body></html>",
  { url: "https://example.test/" },
]);
```

The same tuple goes in `rendererOptions` for `withServerDOM()`. Set `url` if
the rendering code uses cookies or web storage. For Happy DOM options, call
`setRenderer("happy-dom")` before the first `getLibrary()` call, or pass
`{ renderer: "happy-dom" }` to `withServerDOM()`.

LinkeDOM is an opt-in alternative. Select it with `setRenderer("linkedom")`
before the first Hydro import, or pass `{ renderer: "linkedom" }` to
`withServerDOM()`; Vite and Astro accept it in `hydroJS({ renderer: "linkedom" })`.
Deno projects that import the local build can map `linkedom` to
`npm:linkedom@0.18.15` and `parse5` to `npm:parse5@8.1.1`.

LinkeDOM SSR uses parse5 to serialize child HTML directly from the DOM, escaping
text and attributes and preserving `<template>` content. In the renderer's
document, `innerHTML`, `outerHTML`, and deep cloning use the current
`template.content` for templates and elements that contain them. LinkeDOM takes
no `rendererOptions` and has no browser location, per-window storage, or cookie
jar. A session reset drops `document.cookie` assigned during rendering without
touching process storage. The adapter makes `window.DocumentFragment`
constructible, as Bausteine projection requires. Use Happy DOM or jsdom when
components need other APIs LinkeDOM lacks.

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

The [Deno + Hono example](example/apps/deno/server.ts) uses
`withServerDOM()` to render a Bausteine element for each request. Import and
register custom elements after initializing the server DOM, before rendering.

## Chromium SSR

Use the optional Playwright peer for a real browser DOM on the server:

```sh
npm install playwright
npx playwright install chromium
```

Bundle the entry below as browser ESM, including Hydro, and serve it at a trusted
HTTP(S) URL. The default export receives serializable request data and populates
the document. Wait for any asynchronous DOM work before returning.

```js
import { h, render } from "hydro-js";

export default function renderPage({ title }) {
  document.title = title;
  render(h("main", null, h("h1", null, title)), undefined, false);
}
```

```js
import { createServerRenderer } from "hydro-js-integrations/server";

const server = await createServerRenderer({
  renderer: "chromium",
  rendererOptions: { entry: "https://example.test/ssr-entry.js" },
});
try {
  const contents = await server.render({ title: "Hydro SSR" });
  const html = `<!doctype html><html lang="en">${contents}</html>`;
  // Send html as the response body.
} finally {
  await server.close();
}
```

In a server, reuse one renderer and call `close()` on shutdown. Each render uses
a fresh browser context, runs Hydro in SSR mode, and returns `<head>` and `<body>`
HTML, including serializable shadow roots. Configure Playwright with
`launchOptions` and the page-render deadline with `timeoutMs` (default: 10,000).
Chromium runs outside the Node process, so the browser module does the rendering
instead of a Node DOM callback. Supply a fixed, application-controlled entry URL
and trusted code; never choose the entry from request input. Use HTTPS outside
local development.

Page HTTP(S) requests are limited to the entry origin by default. If the entry
needs another trusted origin, add it to `rendererOptions.allowedOrigins` as an
origin with no path, query, or credentials. Redirects, WebSockets, and service
workers are blocked. These browser controls are defense in depth, not a sandbox
for untrusted code. Enforce a separate outbound network policy on the Chromium
process when deploying SSR in production.

## Next.js

Keep the DOM renderers server-only by listing them in `serverExternalPackages`:

> next.config.ts

```js
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["happy-dom", "jsdom", "linkedom"],
};

export default nextConfig;
```

The [Next.js example](example/apps/next/app/page.jsx) renders a Bausteine web
component through [withServerDOM()](example/shared/render.js). Pass only
application-generated markup to the server component's HTML sink. The paired
[client component](example/apps/next/app/panel-client.jsx) imports the custom
element registration in an effect, so the browser upgrades the server-rendered
host without first clearing it. The [panel](example/shared/panel.js) preserves
the disclosure state and cleans up its listeners on disconnect.

For a plain Hydro component without a custom-element upgrade, clearing the
server container and calling `render()` is a client remount, not in-place
hydration. It can lose focus and edits made before the client module loaded.

## Fresh

The [Fresh example](example/apps/fresh/server.ts) uses Preact for
the page shell and `withServerDOM()` for the Bausteine fragment. It does not
need a separate Happy DOM setup.
