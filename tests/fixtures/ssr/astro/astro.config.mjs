import { defineConfig } from "astro/config";
import hydroJS from "hydro-js-integrations/astro";

const renderer =
  process.env.HYDRO_TEST_RENDERER === "jsdom" ? "jsdom" : "happy-dom";

export default defineConfig({ integrations: [hydroJS({ renderer })] });
