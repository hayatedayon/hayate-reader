import js from "@eslint/js"
import noUnsanitized from "eslint-plugin-no-unsanitized"
import stylistic from "@stylistic/eslint-plugin"
import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import reactRefresh from "eslint-plugin-react-refresh"
import tseslint from "typescript-eslint"
import { defineConfig, globalIgnores } from "eslint/config"

export default defineConfig([
  // src-tauri/target は Cargo のビルドの出力を持ち、tauri-codegen が出す圧縮した JS も含む。
  // ESLint はそれを解析できず、リリースビルドのたびに新しいものが増えるので、ビルドのたびに
  // エラーの数が増える。
  globalIgnores(["dist", "coverage", "src-tauri/target", "src-tauri/gen", ".agent-run"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
      // 本の中身は信頼できない HTML。サンドボックスにした iframe にだけ届けてよく、
      // innerHTML・outerHTML・insertAdjacentHTML・document.write には決して渡さない。
      noUnsanitized.configs.recommended,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  // Rust 側のコマンドは src/api.ts からだけ呼ぶ (コマンドの名前と型を 1 か所に置く)
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/api.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@tauri-apps/api/core",
              importNames: ["invoke"],
              message: "Rust のコマンドは src/api.ts の関数から呼ぶ。",
            },
          ],
        },
      ],
    },
  },
  // 動いているアプリを操作する道具 (scripts/agent/・e2e/) は Node で動き、ページの中に
  // 送る関数を持つ
  {
    files: ["scripts/**/*.js", "e2e/**/*.js", "*.config.js"],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2024,
      globals: { ...globals.browser, ...globals.node },
    },
  },
  // 文字列はダブルクォート (Hayate Library・Rust・JSON と同じ)。英語の文言の
  // アポストロフィをエスケープしなくて済む
  {
    files: ["**/*.{js,ts,tsx}"],
    plugins: { "@stylistic": stylistic },
    rules: {
      "@stylistic/quotes": ["error", "double", { avoidEscape: true, allowTemplateLiterals: "always" }],
    },
  },
])
