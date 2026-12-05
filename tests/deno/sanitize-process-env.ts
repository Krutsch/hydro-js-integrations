import process from "node:process";
import { chromiumEnvKeys } from "./env.mjs";

export const chromiumEnv = Object.assign(
  Object.create(null),
  Object.fromEntries(
    chromiumEnvKeys.flatMap((key) => {
      const value = Deno.env.get(key);
      return value === undefined ? [] : [[key, value]];
    }),
  ),
);

process.env = chromiumEnv;
