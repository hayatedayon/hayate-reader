import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App.tsx"
import { I18nProvider } from "./i18n/I18nProvider"
import { loadStoredSettings, resolveFontStack, usesBundledFont } from "./hooks/useTheme"
import { loadSettings } from "./settingsFile"
import { installContextMenuGuard } from "./contextMenu"
import { appBaseUrl, bundledFontFaces, bundledFontsIn, preloadBundledFonts } from "./theme/bundledFonts"

// 右クリックの既定のメニュー (「再読み込み」で本が閉じる) を、文字を入力する欄のほかでは出さない
installContextMenuGuard()

// 同梱したフォントを、画面 (表示パネルのフォントの見本) でも使えるようにする。本の章は
// 別の文書なので、選んだときに chapterHtml.ts が入れる
const fontFaces = document.createElement("style")
fontFaces.textContent = bundledFontFaces(appBaseUrl())
document.head.append(fontFaces)

// 保存した設定を読み終えてから描く。読むまでの間は何も描かないので、既定の値で一瞬出てから
// 保存した設定に変わることがない (Rust 側がメモリから返す IPC 1 回。settingsFile.ts)
await loadSettings()

// 本を開く前に、保存したフォントを読み始めておく。章は文書ごとにフォントを読み直すので、
// 1 度読んで blob: URL で渡す (theme/bundledFonts.ts の preloadBundledFonts)
const stored = loadStoredSettings()
if (usesBundledFont(stored)) void preloadBundledFonts(bundledFontsIn(resolveFontStack(stored)))

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
)
