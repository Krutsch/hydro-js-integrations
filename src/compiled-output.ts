export const compiledSSRKey = "hydro-js-integrations/compiled-ssr";

export type CompiledOutput = string | AsyncIterable<string>;

export function isCompiledSSR(
  value: unknown,
): value is (
  props: Record<string, unknown>,
) => CompiledOutput | Promise<string> {
  return (
    typeof value === "function" &&
    Reflect.get(value, Symbol.for(compiledSSRKey)) === true
  );
}

export async function collectCompiledOutput(
  output: CompiledOutput,
): Promise<string> {
  if (typeof output === "string") return output;
  let html = "";
  for await (const chunk of output) html += chunk;
  return html;
}
