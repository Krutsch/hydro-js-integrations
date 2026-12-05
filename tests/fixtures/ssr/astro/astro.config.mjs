import { defineConfig } from "astro/config";
import hydroJS from "hydro-js-integrations/astro";

const renderer = process.env.HYDRO_TEST_RENDERER;
if (!renderer) {
  throw new Error(`Unknown HYDRO_TEST_RENDERER: ${renderer}`);
}

export default defineConfig({
  integrations: [
    hydroJS(
      renderer === "compiler" || renderer === "chromium" ? {} : { renderer },
    ),
  ],
});
