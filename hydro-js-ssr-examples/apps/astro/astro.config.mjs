import { defineConfig } from "astro/config";
import hydroJS from "hydro-js-integrations/astro";

export default defineConfig({ integrations: [hydroJS()] });
