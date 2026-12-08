import path from "node:path";
import { defineConfig } from "vitest/config";

// 本物のアプリを起動する通しのテスト (e2e/)。`npm test` とは分けておく。アプリは 1 つしか
// 動かせないので、ファイルは 1 つずつ順に動かす。
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/**/*.e2e.js"],
    fileParallelism: false,
    testTimeout: 60_000,
    env: {
      HAYATE_E2E_LOG: path.resolve(process.env.HAYATE_AGENT_RUN_DIR ?? ".agent-run", "e2e-events.jsonl"),
    },
  },
});
