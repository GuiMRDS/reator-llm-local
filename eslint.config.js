// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import n from "eslint-plugin-n";
import reactHooks from "eslint-plugin-react-hooks";
import { reactRefresh } from "eslint-plugin-react-refresh";
import prettier from "eslint-config-prettier/flat";
import globals from "globals";

const nodeFiles = [
  "packages/**/*.{ts,mts,cts,js,mjs,cjs}",
  "apps/daemon/**/*.{ts,mts,cts,js,mjs,cjs}",
  // Electron main process runs on Node.
  "apps/desktop/**/*.{ts,mts,cts,js,mjs,cjs}",
  "*.{ts,js,mjs,cjs}",
  // Release and test tooling run by CI.
  "scripts/**/*.{js,mjs,cjs}",
  "apps/web/vite.config.ts",
];

export default defineConfig(
  globalIgnores(["**/dist/", "**/node_modules/", "**/coverage/", "release/"]),

  // Base: ESLint + typescript-eslint with type information (typed linting).
  {
    files: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      // Fire-and-forget is explicit with `void`.
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: true }],
    },
  },
  // Plain JS config files aren't in tsconfig: no type-aware rules there.
  {
    files: ["**/*.{js,cjs,mjs}"],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Node.js: daemon, core, Electron main, tooling configs.
  {
    files: nodeFiles,
    extends: [n.configs["flat/recommended-module"]],
    languageOptions: { globals: globals.node },
    // Workspace package.json files have no "engines"; use the root one (Node 24).
    settings: { node: { version: ">=24.0.0" } },
    rules: {
      // TypeScript already resolves imports (incl. workspace packages and .ts extensions).
      "n/no-missing-import": "off",
      // Dev dependencies are hoisted to the root package.json in this monorepo.
      "n/no-extraneous-import": "off",
      "n/no-unpublished-import": "off",
      // Exiting with a clear message is intended in the daemon entry point.
      "n/no-process-exit": "off",
    },
  },
  {
    // Electron is provided by the runtime, not a dependency of the bundle.
    files: ["apps/desktop/**/*.ts"],
    rules: { "n/no-unpublished-import": "off" },
  },

  // Web UI: React in the browser.
  {
    files: ["apps/web/src/**/*.{ts,tsx}", "apps/web/test/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat["recommended-latest"], reactRefresh.configs.vite()],
    languageOptions: { globals: globals.browser },
  },

  // Design prototypes: plain browser scripts sharing helpers through window.
  {
    files: ["design/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...globals.browser,
        icon: "readonly",
        ICONS: "readonly",
        createMockDaemon: "readonly",
        snapshotEvents: "readonly",
        loadedBytes: "readonly",
        fmtBytes: "readonly",
        STATE_LABEL: "readonly",
      },
    },
  },

  // Tests: test doubles legitimately use loose types.
  {
    files: ["**/test/**/*.{ts,tsx}", "packages/core/src/testing/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/require-await": "off",
    },
  },

  // Prettier owns formatting: turn off any rule that would fight it. Must be last.
  prettier,
);
