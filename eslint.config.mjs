import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

// Declared inline instead of adding the `globals` package, so the toolchain
// dependency set stays unchanged. Only names this repository actually uses are
// listed; add a name here when new Node/browser code needs it.
const NODE_GLOBALS = {
  Buffer: "readonly",
  __dirname: "readonly",
  __filename: "readonly",
  clearImmediate: "readonly",
  clearInterval: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  exports: "writable",
  fetch: "readonly",
  global: "readonly",
  module: "writable",
  process: "readonly",
  queueMicrotask: "readonly",
  require: "readonly",
  setImmediate: "readonly",
  setInterval: "readonly",
  setTimeout: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
};

const BROWSER_GLOBALS = {
  Blob: "readonly",
  cancelAnimationFrame: "readonly",
  clearInterval: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  document: "readonly",
  fetch: "readonly",
  File: "readonly",
  FormData: "readonly",
  Headers: "readonly",
  location: "readonly",
  navigator: "readonly",
  performance: "readonly",
  requestAnimationFrame: "readonly",
  Request: "readonly",
  Response: "readonly",
  setInterval: "readonly",
  setTimeout: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  window: "readonly",
};

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/out/**",
      "**/*.tsbuildinfo",
      "pnpm-lock.yaml",
      // esbuild bundle; regenerate with
      // apps/mcp-app/scripts/build-studio-runtime.mjs
      "apps/mcp-app/src/workbench/generated/**",
      // Local agent/git worktrees are independent checkouts, not part of this
      // tree. They live under these paths and are excluded from git.
      "**/.claude/worktrees/**",
      "**/.kilo/worktrees/**",
      "**/.kilocode/worktrees/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    ignores: ["docs/research/style-intelligence/demos/woodcut/film/**"],
    languageOptions: { globals: NODE_GLOBALS },
  },
  {
    files: ["packaging/launch.cjs"],
    rules: { "@typescript-eslint/no-require-imports": ["error", { allow: ["^node:"] }] },
  },
  {
    // Research demo renderers run in Node and also pass browser-context callbacks
    // to page.evaluate().
    files: [
      "docs/research/style-intelligence/demos/woodcut/*.{js,mjs}",
      "docs/research/style-intelligence/demos/woodcut/core/**/*.{js,mjs}",
    ],
    languageOptions: { globals: { ...NODE_GLOBALS, ...BROWSER_GLOBALS } },
  },
  {
    // The film/ scripts are browser modules loaded by the demo page.
    files: ["docs/research/style-intelligence/demos/woodcut/film/**/*.js"],
    languageOptions: { globals: BROWSER_GLOBALS },
  },
  prettier,
);
