export declare const compiledSSRKey = "hydro-js-integrations/compiled-ssr";
export type CompiledOutput = string | AsyncIterable<string>;
export declare function isCompiledSSR(value: unknown): value is (props: Record<string, unknown>) => CompiledOutput | Promise<string>;
export declare function collectCompiledOutput(output: CompiledOutput): Promise<string>;
