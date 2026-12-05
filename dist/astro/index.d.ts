import hydroJSVite from "../vite.js";
import type { AstroIntegration } from "astro";
export default function hydroJS(options?: Parameters<typeof hydroJSVite>[0]): AstroIntegration;
