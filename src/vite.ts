import { version } from "vite";
import MagicString from "magic-string";
import type { CompileSSROptions } from "./compiler.js";
import { compiledSSRKey } from "./compiled-output.js";
import type { DOMFallbackIntrinsics, Renderer } from "./server.js";
import {
  type ImportBinding,
  type NamedImport,
  parseDOMFallbackExports,
  parseModuleImports,
} from "./vite-imports.js";

const JSX_TOKEN = "/*Add JSX*/";
const JSX_TOKEN_SEMICOLON = `${JSX_TOKEN};`;
function getHydroBindings(imports: NamedImport[]) {
  const bindings = new Map([["h", "h"]]);
  for (const declaration of imports) {
    for (const binding of declaration.bindings) {
      if (binding.typeOnly) continue;
      bindings.set(
        binding.local,
        binding.local === binding.imported
          ? binding.imported
          : `${binding.imported}: ${binding.local}`,
      );
    }
  }
  return Array.from(bindings.values());
}

function findBinding(bindings: ImportBinding[], imported: string) {
  return bindings.find(
    (binding) => !binding.typeOnly && binding.imported === imported,
  )?.local;
}

function addBinding(bindings: ImportBinding[], imported: string, code: string) {
  const usedNames = new Set(bindings.map((binding) => binding.local));
  let local = imported;
  if (usedNames.has(local) || new RegExp(`\\b${local}\\b`).test(code)) {
    local = `__hydro_${imported}`;
    let suffix = 2;
    while (usedNames.has(local) || new RegExp(`\\b${local}\\b`).test(code)) {
      local = `__hydro_${imported}_${suffix++}`;
    }
  }
  bindings.push({ imported, local, typeOnly: false });
  return local;
}

function renderBinding(binding: ImportBinding) {
  const bindingText =
    binding.local === binding.imported
      ? binding.imported
      : `${binding.imported} as ${binding.local}`;
  return binding.typeOnly ? `type ${bindingText}` : bindingText;
}

function renderImport(bindings: ImportBinding[], source: string) {
  return `import { ${bindings
    .map(renderBinding)
    .join(", ")} } from "${source}";`;
}

function removeRuntimeImport(magic: MagicString, declaration: NamedImport) {
  if (declaration.bindings.some((binding) => binding.typeOnly)) {
    const typeBindings = declaration.bindings.filter(
      (binding) => binding.typeOnly,
    );
    magic.overwrite(
      declaration.start,
      declaration.end,
      renderImport(typeBindings, declaration.source),
    );
  } else {
    magic.remove(declaration.start, declaration.end);
  }
}

function transformResult(magic: MagicString, id: string) {
  return {
    code: magic.toString(),
    map: magic.generateMap({
      hires: "boundary",
      source: id,
      includeContent: true,
    }),
  };
}

function domFallback(
  id: string,
  query: URLSearchParams,
  entries: { name: string; intrinsics?: DOMFallbackIntrinsics }[],
  renderer?: Renderer,
) {
  query.delete("hydro-ssr");
  query.delete("fallback");
  const source = `${id}${query.size ? `?${query}` : ""}`;
  const bindings = entries.map(({ name, intrinsics }, index) => {
    const local = `$fallback${index}`;
    return `const ${local} = (props) => renderDOMComponent($load, ${JSON.stringify(
      name,
    )}, props, ${JSON.stringify(renderer) ?? "undefined"}${
      intrinsics ? `, ${JSON.stringify(intrinsics)}` : ""
    });
Object.defineProperty(${local}, Symbol.for(${JSON.stringify(
      compiledSSRKey,
    )}), { value: true });
export { ${local} as ${name} };`;
  });
  return {
    code: `import { renderDOMComponent } from "hydro-js-integrations/server";
const $load = () => import(${JSON.stringify(source)});
${bindings.join("\n")}`,
    map: null,
  };
}

export default function hydroJS({
  renderer,
  dataHelpers,
}: {
  renderer?: Renderer;
  dataHelpers?: CompileSSROptions["dataHelpers"];
} = {}) {
  return {
    name: "hydro-js-plugin",
    config() {
      return Number(version.split(".")[0]) >= 8
        ? {
            oxc: {
              jsx: {
                runtime: "classic" as const,
                pragma: "h",
                pragmaFrag: "h",
                development: false,
              },
              jsxInject: JSX_TOKEN,
            },
          }
        : {
            esbuild: {
              jsxFactory: "h",
              jsxFragment: "h",
              jsxDev: false,
              jsxInject: JSX_TOKEN,
            },
          };
    },
    async transform(code: string, id: string, options?: { ssr?: boolean }) {
      const tokenStart = code.indexOf(JSX_TOKEN_SEMICOLON);
      const queryIndex = id.indexOf("?");
      const query =
        queryIndex < 0 ? null : new URLSearchParams(id.slice(queryIndex + 1));
      if (query?.has("hydro-ssr")) {
        if (!options?.ssr) {
          throw new Error(`The hydro-ssr import is server-only: ${id}`);
        }
        const entries = query.get("hydro-ssr")!.split(",");
        if (entries.some((name) => !/^[a-zA-Z_]\w*$/.test(name))) {
          throw new SyntaxError(
            `Expected comma-separated component names: ${id}`,
          );
        }
        const fallback = query.get("fallback");
        if (fallback !== null && fallback !== "dom") {
          throw new Error(`Unknown Hydro SSR fallback: ${fallback}`);
        }
        const { compileSSRModule, UnsupportedSSRSource } =
          await import("./compiler.js");
        try {
          return compileSSRModule(
            code,
            { entries, filename: id, dataHelpers },
            {
              jsx: tokenStart !== -1,
              onlyExports: true,
            },
          );
        } catch (error) {
          if (fallback !== "dom" || !(error instanceof UnsupportedSSRSource)) {
            throw error;
          }
          const exports = await parseDOMFallbackExports(code);
          const selected = entries.map((name) => {
            if (!exports.has(name)) {
              throw new SyntaxError(
                `${id}: ${name} is not an exported component`,
              );
            }
            return { name, intrinsics: exports.get(name) };
          });
          return domFallback(
            id.slice(0, queryIndex),
            query,
            selected,
            renderer,
          );
        }
      }
      if (tokenStart !== -1) {
        const magic = new MagicString(code, { filename: id });
        if (options?.ssr) {
          const imports = await parseModuleImports(code);
          const hydroImports = imports.named.filter(
            (declaration) => declaration.source === "hydro-js",
          );
          const unsupportedHydroImports = imports.unsupported.filter(
            (declaration) =>
              declaration.source === "hydro-js" && !declaration.typeOnly,
          );
          if (unsupportedHydroImports.length > 0) {
            const declaration = unsupportedHydroImports[0];
            throw new Error(
              `Cannot rewrite ${declaration.reason} hydro-js import in SSR module ${id}; use named imports`,
            );
          }

          const hydroBindings = getHydroBindings(hydroImports);
          for (const declaration of hydroImports) {
            removeRuntimeImport(magic, declaration);
          }

          const serverImports = imports.named.filter(
            (declaration) =>
              declaration.source === "hydro-js-integrations/server",
          );
          const serverBindings = serverImports.flatMap(
            (declaration) => declaration.bindings,
          );
          const getLibrary =
            findBinding(serverBindings, "getLibrary") ??
            addBinding(serverBindings, "getLibrary", code);
          const setRenderer = renderer
            ? (findBinding(serverBindings, "setRenderer") ??
              addBinding(serverBindings, "setRenderer", code))
            : undefined;

          const hImport = `\n${
            renderer ? `${setRenderer}(${JSON.stringify(renderer)});` : ""
          }const { ${hydroBindings.join(", ")} } = await ${getLibrary}();\n`;
          const serverImport = renderImport(
            dedupeBindings(serverBindings),
            "hydro-js-integrations/server",
          );
          if (serverImports.length > 0) {
            magic.remove(tokenStart, tokenStart + JSX_TOKEN_SEMICOLON.length);
            for (const declaration of serverImports.slice(1)) {
              magic.remove(declaration.start, declaration.end);
            }
            magic.overwrite(
              serverImports[0].start,
              serverImports[0].end,
              `${serverImport};${hImport}`,
            );
          } else {
            magic.overwrite(
              tokenStart,
              tokenStart + JSX_TOKEN_SEMICOLON.length,
              `${serverImport};${hImport}`,
            );
          }
        } else {
          const tokenEnd = tokenStart + JSX_TOKEN_SEMICOLON.length;
          const { named } = await parseModuleImports(code, "hydro-js");
          const hasFactory = named.some(({ bindings }) =>
            bindings.some(
              ({ imported, local, typeOnly }) =>
                !typeOnly && imported === "h" && local === "h",
            ),
          );
          if (hasFactory) magic.remove(tokenStart, tokenEnd);
          else
            magic.overwrite(
              tokenStart,
              tokenEnd,
              'import { h } from "hydro-js";\n',
            );
        }

        return transformResult(magic, id);
      }
    },
  };
}

function dedupeBindings(bindings: ImportBinding[]) {
  const seen = new Set<string>();
  return bindings.filter((binding) => {
    const key = `${binding.imported}:${binding.local}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
