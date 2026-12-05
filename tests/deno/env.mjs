export const chromiumEnvKeys = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
];

// Required by Fresh's build metadata and Deno's child-process compatibility layer.
export const forwardedDenoEnvKeys = [
  ...chromiumEnvKeys,
  "DENO_DEPLOYMENT_ID",
  "GITHUB_SHA",
  "CI_COMMIT_SHA",
];

export const allowedDenoEnvKeys = [...forwardedDenoEnvKeys, "NODE_V8_COVERAGE"];
