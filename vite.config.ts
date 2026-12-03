/// <reference types="vitest/config" />
import { readFileSync } from "node:fs"
import { defineConfig } from "vite"
// 画面は React の API で書き、動かすのは Preact (preact/compat)。react・react-dom の
// import を preact/compat に差し替える。React 本体より JS が小さく、起動が軽い。
// 型の検査は @types/react のまま (tsconfig)。テスト (vitest) も同じ差し替えで動く
import preact from "@preact/preset-vite"

// 開発版 (tauri dev) の webview は、Tauri のカスタムプロトコルを通らず Vite の開発サーバーから
// 直接読むので、tauri.conf.json の CSP は届かない。開発サーバーの応答に同じ指定 (devCsp) を
// 付け、章の文書 (blob:) が親からそれを継ぐようにする。文字列の写しは持たず、読み込んで使う
const devCsp: string = (
  JSON.parse(readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8")) as {
    app: { security: { devCsp: string } }
  }
).app.security.devCsp

// https://vite.dev/config/
export default defineConfig({
  plugins: [preact()],
  server: {
    headers: { "Content-Security-Policy": devCsp },
    // 変化を見張る範囲から外す。src-tauri/target はビルド中の exe がロックされていて、
    // Windows では見張ろうとすると EBUSY で Vite ごと落ちる。.agent-run はテスト中に
    // アプリが書き込む。
    watch: { ignored: ["**/src-tauri/**", "**/.agent-run/**"] },
  },
  // preview は server.headers を引き継ぐ。ビルドした dist を見るだけの確認用で、Tauri のアプリは
  // これを通らない (CSP は Tauri が付ける) ので、開発版の CSP は付けない
  preview: { headers: {} },
  test: {
    // 探す範囲を src の中に留める。src-tauri/target は生成した JS を持ち、既定の
    // glob だとそこまでたどってしまう。
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/main.tsx", "src/testing/**"],
      reporter: ["text", "html", "lcov"],
    },
  },
})
