import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { allowedDenoEnvKeys, forwardedDenoEnvKeys } from "./deno/env.mjs";

const browserPath = chromium.executablePath();
const denoEnv = Object.fromEntries(
  forwardedDenoEnvKeys.flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]]],
  ),
);
const denoInfo = spawnSync("deno", ["info", "--json"], {
  encoding: "utf8",
});
if (denoInfo.error) throw denoInfo.error;
if (denoInfo.status !== 0) {
  throw new Error(denoInfo.stderr || "deno info failed");
}
const denoDir = JSON.parse(denoInfo.stdout).denoDir;
const repo = fileURLToPath(new URL("../", import.meta.url));
const args = [
  "test",
  "--config",
  fileURLToPath(new URL("./deno/deno.json", import.meta.url)),
  "--frozen",
  `--allow-env=${allowedDenoEnvKeys.join(",")}`,
  `--allow-read=${repo},${denoDir},${browserPath}`,
  "--allow-net=127.0.0.1",
  `--allow-run=${browserPath}`,
  "--allow-sys=homedir,osRelease",
  `--allow-write=${tmpdir()}`,
  fileURLToPath(new URL("./deno/", import.meta.url)),
  "--",
  browserPath,
];
const result = spawnSync("deno", args, {
  stdio: "inherit",
  env: { ...denoEnv, DENO_DIR: denoDir },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
