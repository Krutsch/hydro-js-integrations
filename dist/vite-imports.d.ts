import type { DOMFallbackIntrinsics } from "./server.js";
export type ImportBinding = {
    imported: string;
    local: string;
    typeOnly: boolean;
};
export type NamedImport = {
    start: number;
    end: number;
    source: string;
    bindings: ImportBinding[];
};
export type UnsupportedImport = {
    start: number;
    end: number;
    source: string;
    reason: "default" | "namespace" | "side-effect" | "combined";
    typeOnly: boolean;
};
export type ModuleImports = {
    named: NamedImport[];
    unsupported: UnsupportedImport[];
};
export declare function parseDOMFallbackExports(code: string): Promise<Map<string, DOMFallbackIntrinsics | undefined>>;
export declare function parseModuleImports(code: string, source?: string): Promise<ModuleImports>;
