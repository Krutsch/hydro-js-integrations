# Hydro SSR Examples

Vite, Astro, Next.js, Deno + Hono, and Fresh render the same
[Bausteine web component](shared/panel.js) with `hydro-js-integrations`. The
**Review notes** disclosure already contains the notes and count on the server.
It opens with or without JavaScript and stays open when the client loads. In the
browser, Hydro's `onMount` connects the search field, and Bausteine's `onProjected`
keeps the count and filter in sync when notes are added or removed. Both hooks
release their listeners on disconnect.

## Run A Demo

Use the latest stable Node release within the supported range in
[package.json](package.json), and Deno 2.9+.

```sh
npm ci
```

Choose an app and run its command from this directory.

| App         | Command                                                                              | URL                     |
| ----------- | ------------------------------------------------------------------------------------ | ----------------------- |
| Vite        | `node apps/vite/server.mjs`                                                          | `http://127.0.0.1:5173` |
| Astro       | `npm exec -- astro dev --root apps/astro --ignore-lock --host 127.0.0.1 --port 4321` | `http://127.0.0.1:4321` |
| Next.js     | `npm exec -- next dev apps/next --hostname 127.0.0.1 --port 3000`                    | `http://127.0.0.1:3000` |
| Deno + Hono | `deno task dev:hono`                                                                 | `http://127.0.0.1:8000` |
| Fresh       | `deno task dev:fresh`                                                                | `http://127.0.0.1:8001` |

On Node 27 alpha, Next.js 16.5's dev server can fail while reading HTTP headers.
To stay on the prerelease, build and preview the Next static export instead:

```sh
npm exec -- next build apps/next
npm exec -- vite preview apps/next --outDir out --host 127.0.0.1 --port 3000
```

The Deno tasks bundle the client module before starting the server. Fresh 2.3
uses Preact 10 for its page shell.

This folder can move to its own GitHub repository unchanged. Both lockfiles use
published packages; nothing needs the parent repository or a sibling demo.
