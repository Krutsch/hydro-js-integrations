export interface CompileSSROptions {
    entries: readonly string[];
    filename?: string;
    dataHelpers?: Readonly<Record<string, readonly string[]>>;
}
export declare class UnsupportedSSRSource extends SyntaxError {
}
export declare function compileSSR(source: string, options: CompileSSROptions): string;
export declare function compileSSRModule(source: string, { entries, filename, dataHelpers }: CompileSSROptions, { jsx, onlyExports, sourceMap }?: {
    jsx?: boolean | undefined;
    onlyExports?: boolean | undefined;
    sourceMap?: boolean | undefined;
}): {
    code: string;
    map: import("magic-string").SourceMap | null;
};
