export const compiledSSRKey = "hydro-js-integrations/compiled-ssr";
export function isCompiledSSR(value) {
    return (typeof value === "function" &&
        Reflect.get(value, Symbol.for(compiledSSRKey)) === true);
}
export async function collectCompiledOutput(output) {
    if (typeof output === "string")
        return output;
    let html = "";
    for await (const chunk of output)
        html += chunk;
    return html;
}
