import { defineConfig } from "vitest/config";

// 本物のアプリを起動する通しのテスト (e2e/)。`npm test` とは分けておく。アプリは 1 つしか
// 動かせないので、ファイルは 1 つずつ順に動かす。
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/**/*.e2e.js"],
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
