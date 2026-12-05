import type { CompileSSROptions } from "./compiler.js";
import type { Renderer } from "./server.js";
export default function hydroJS({ renderer, dataHelpers, }?: {
    renderer?: Renderer;
    dataHelpers?: CompileSSROptions["dataHelpers"];
}): {
    name: string;
    config(): {
        oxc: {
            jsx: {
                runtime: "classic";
                pragma: string;
                pragmaFrag: string;
                development: boolean;
            };
            jsxInject: string;
        };
        esbuild?: undefined;
    } | {
        oxc?: undefined;
        esbuild: {
            jsxFactory: string;
            jsxFragment: string;
            jsxDev: boolean;
            jsxInject: string;
        };
    };
    transform(code: string, id: string, options?: {
        ssr?: boolean;
    }): Promise<{
        code: string;
        map: import("magic-string").SourceMap | null;
    } | undefined>;
};
