<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" height="180" alt="Hayate Reader">
  </picture>
</h1>

Hayate Reader is an app for reading EPUBs with vertical text, Aozora Bunko texts, and comics on your own device.

[![CI](https://github.com/hayatedayon/hayate-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/hayatedayon/hayate-reader/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/hayatedayon/hayate-reader?sort=semver&display_name=tag)](https://github.com/hayatedayon/hayate-reader/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/hayatedayon/hayate-reader/total)](https://github.com/hayatedayon/hayate-reader/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
<br>
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-1.96%2B-DEA584?logo=rust&logoColor=white)](https://www.rust-lang.org)

[日本語](README.md) | **English**

[Installation](#-installation) · [Usage](#-usage) · [Features](#-features) · [User guide](docs/en/usage.md) · [Project page](https://hayatedayon.github.io/hayate-reader/en/) · [Development](#%EF%B8%8F-development)

## 📦 Installation

Download the file for your OS from the [release page](https://github.com/hayatedayon/hayate-reader/releases/latest).

Starting with 0.1.1, the file name lists the app, version, OS and CPU architecture in that order. Windows installers include `-setup` and portable builds include `-portable`. On macOS, choose `macos-arm64` for Apple silicon or `macos-x64` for Intel. For portable builds, choose `-portable.zip` on Windows or `-portable.tar.gz` on Linux.

| OS | File | Requirements |
| --- | --- | --- |
| Windows (x64) | `.msi` or `.exe` (NSIS installer) | Windows 10 or later |
| Windows (32-bit) | `.msi` or `.exe` with `x86` in the file name | 32-bit Windows 10 |
| macOS (Apple Silicon / Intel) | `.dmg` | macOS 10.15 or later |
| Linux (x64) | `.deb` / `.rpm` / `.AppImage` | glibc 2.35 or later (Ubuntu 22.04 equivalent), WebKitGTK 4.1 |
| Windows / Linux (no install) | `…-portable.zip` / `…-portable.tar.gz` | Same as above |

> [!NOTE]
> Release files are unsigned, so macOS and Windows ask for confirmation on first launch.
>
> - **macOS**: open **Privacy & Security** in **System Settings** (**Security & Privacy** in **System Preferences** on macOS 12 and earlier), then choose **Open Anyway**.
> - **Windows**: on the confirmation screen, select **More info** and then **Run anyway**.

<details>
<summary>Tested environments</summary>

- We tested the app on Linux (Wayland) and Windows (64-bit and 32-bit) hardware.
- GitHub Actions builds and tests the macOS version. Testing on Mac hardware is still pending.
- If you try the app on macOS, please report how it went in [Issues](https://github.com/hayatedayon/hayate-reader/issues/new/choose).

</details>

<details>
<summary>Package details</summary>

To use the app without installing it, extract the portable archive and run the executable inside.
Each archive contains a single executable. The portable app makes no registry changes or file associations, and it saves your settings and reading position in the [same locations as the installed app](docs/en/usage.md#reading-records-and-settings).
To open `.epub` or `.cbz` files by double-clicking in your file manager, choose a package that registers file associations automatically.

| OS | Behaviour |
| --- | --- |
| Windows (`.msi` / `.exe`) | Registered during installation |
| macOS (`.dmg`) | Registered once you launch the app for the first time |
| Linux (`.deb` / `.rpm`) | Registered during installation. If nothing changes, run `sudo update-desktop-database /usr/share/applications` |
| Linux (`.AppImage`) | Not registered automatically. Use "Open with" or install a `.desktop` file yourself |

</details>

## 🚀 Usage

To open an EPUB, comic (`.cbz`), text file such as an Aozora Bunko text (`.txt`), or [supported ZIP](docs/en/usage.md#how-zip-files-are-classified), drop it onto the window or select it using **Open a file** on the start screen or **Open** in the toolbar while reading.
To open `.txt` and `.zip` files, use Hayate Reader’s window. The app leaves their file associations to the other apps that use those extensions.

Find the app version at the bottom of the settings panel and use **Copy for report** to copy the details for a bug report.

### [User guide](docs/en/usage.md)

<details>
<summary>User guide contents</summary>

- [Reading controls](docs/en/usage.md#reading-controls)
- [Reading records and settings](docs/en/usage.md#reading-records-and-settings)
- [Syncing between computers](docs/en/usage.md#syncing-between-computers)
- [Security and privacy](docs/en/usage.md#-security-and-privacy)
- [♿ Accessibility](docs/en/usage.md#-accessibility)
- [Verifying release files and the SBOM](docs/en/usage.md#verifying-release-files-and-the-sbom)

</details>

## ✨ Features

<img src="docs/screenshot-dark.png" alt="Vertical Japanese text, dark theme, two-page spread" width="860">

<details>
<summary>Sepia theme and highlights, a horizontal book</summary>

![Sepia theme, with highlights drawn over the text and listed in the sidebar](docs/screenshot-sepia.png)

![An English book written horizontally, light theme, two-page spread](docs/screenshot-light.png)

</details>

<sub>The books shown are <i>I Am a Cat</i> by Natsume Soseki and <i>Alice’s Adventures in Wonderland</i> by Lewis Carroll (both public domain).</sub>

### 📖 Reading in vertical text

Hayate Reader detects vertical text and right-to-left binding from the EPUB metadata. It supports ruby annotations, horizontal characters within vertical text (*tate-chu-yoko*), and vertical brackets and punctuation. Aozora Bunko texts, whether plain `.txt` files or ZIP archives containing them, appear in vertical text with their ruby, headings, emphasis dots, and indentation.

Click a note reference to read the note right there, without leaving the page. The **Aa** (display) panel in the toolbar or the <kbd>v</kbd> key turns a vertical book horizontal, or a horizontal book vertical, and the choice is remembered for each book.

### ⚡ Light and fast

A desktop app built with Tauri and Rust.

The app loads chapters when needed and prepares upcoming pages in the background for smooth page turns. It sets how far to look ahead by page count, so a long chapter only needs the next chapter to be prepared. To open a comic several hundred megabytes in size, the app reads the ZIP central directory, which lists the files in the archive.

### 🎨 Make it yours

Choose a light, dark, or sepia theme, or create your own with custom background, text, and link colors. The default, **Auto**, follows your system’s light or dark setting.

You can also choose the font size (12–32px), line height, page width (the shape of a book, or the width of the window), margins (down to 0px), the middle margin of a spread (down to 0px), letter spacing, whether ruby is shown, the font, and two-page or single-page view. Settings are restored on the next launch.

<details>
<summary>Display settings and fonts</summary>

Use **Saved displays** at the top of the **Aa** panel to save up to 20 named sets of display settings. A set includes the font, font size, line height, letter spacing, margins, gutter, page width, spread or single-page view, and ruby visibility. Switch with one click. For example, you could save **Novel** with a Mincho font, a two-page spread, and narrow margins, and **Technical** with a Gothic font, a single page, and generous line spacing. You can rename a set, overwrite it with the current settings, or delete it after confirming. The theme and the book-specific settings for text direction and spread alignment are stored separately.

- When the window is too short for a book-shaped page to be a comfortable width (400x300, for example), the page is widened automatically to 360px, never past the width of the window.
- Even at the width of the window, horizontal lines are kept to about 40 characters.
- Set the gutter to 0 px to typeset vertical text continuously across both pages as a single page. Horizontal spreads keep a gap of at least two characters so the lines on either side stay distinct.
- Two pages is the default, and they appear side by side only when the window is wide and landscape.

All of these sit in the **Aa** (display) panel in the toolbar, which leaves the page undimmed so you can compare as you change them.

Besides Dokusho UD Mincho (the default), Dokusho UD Gothic and [RinMincho](https://rinmincho.pages.dev/), **you can pick any font installed on your computer**. The font you picked from your computer is remembered when you switch to another, so one click on its tile brings it back. Dokusho UD Mincho, Dokusho UD Gothic and RinMincho ship with the app, so they look the same on every computer.

[Dokusho UD Mincho and Dokusho UD Gothic](https://github.com/hayatedayon/dokusho-ud-fonts) are reading fonts based on Morisawa’s BIZ UD Mincho and BIZ UD Gothic. Only the Latin letters come from the proportional BIZ UDP fonts of the same design. Kana and punctuation sit on the full-width grid, and each Latin letter keeps its own width.

</details>

### ⌨️ Keyboard friendly

Turn pages with the arrow keys, <kbd>Space</kbd>, <kbd>PageUp</kbd> and <kbd>PageDown</kbd>, vim keys (`hjkl`, `gg`, `G`), a click on the edge of the page, or a swipe on a touch screen.

- `b` bookmarks a page, `m` writes a note on it, <kbd>Backspace</kbd> takes you back after a jump, <kbd>Ctrl</kbd>+<kbd>F</kbd> searches the text, `f` selects the links and note references on the page so they can be opened from the keyboard alone, and `?` lists every shortcut.
- Table of contents (with the chapter you are in marked), a position slider (with the pages left in the chapter and the time left to read) and fullscreen are built in. While you read, the toolbar buttons fade away and come back when you move the mouse. The margin under the text always shows the chapter, the pages left in it and how far into the book you are (not with a margin under 20px, on a page that is only a picture, or in comics).
  Use <kbd>F11</kbd> to toggle fullscreen. Press <kbd>Esc</kbd> to exit fullscreen once any open panels or dialogs are closed.
  While you read in fullscreen, the reading area fills the screen and the toolbar appears over the page.
  If you enable your system’s higher contrast setting, the toolbar stays above the reading area in fullscreen.

### 🖍️ Highlights and reading notes

Select text with the mouse to highlight it in one of four colors or copy it. Add notes to highlights and bookmarks, and review them in the sidebar. You can export bookmarks, notes, and highlights together as Markdown. Your annotations stay with the book when you move its file and remain available as you read more books.

Reader records at most one completion per book per day.

### 📚 Comics (CBZ) too

Comic archives (`.cbz`, pictures in a ZIP) open as well. Pages turn right to left, and a wide window shows them as two-page spreads. A `ComicInfo.xml`, when there is one, gives the title, the author and the binding.

When a ZIP or CBZ opens as a comic, press <kbd>d</kbd> or choose **Page turn direction** in **Aa** (display) to switch between right-to-left and left-to-right page turns. Reader remembers the direction for each book.

### 🔒 Private by design

The app makes no network connections. It neither checks for updates nor sends usage statistics, and it leaves JavaScript in books disabled.

### 🖥️ Windows, macOS and Linux

Installers for Windows, macOS and Linux. Double-click an EPUB or CBZ associated with Hayate Reader to open it. The window opens at the size and place it was last closed at. The interface is available in Japanese and English.

When you choose a sync folder, the app writes its records there and your file sync service copies them to your other devices. Hayate has no sync server of its own. Sync covers reading positions, bookmarks, notes, highlights, and other records.

### Supported formats

<details>
<summary>Format requirements</summary>

| Format | Supported |
| --- | :---: |
| DRM-free EPUB 3 (Navigation Document) | ✅ |
| DRM-free EPUB 2 (NCX table of contents) | ✅ |
| Reflowable / fixed layout (pre-paginated) | ✅ |
| Vertical writing (vertical-rl), right-to-left binding | ✅ |
| Switching between vertical and horizontal text (not fixed layout or comics) | ✅ |
| Text (`.txt`, or a `.zip` holding one `.txt`; with or without an Aozora Bunko notation legend or colophon. Shift_JIS, UTF-8, or UTF-16) | ✅ |
| Comic archive (`.cbz`, or a `.zip` of pictures; if the ZIP includes description text files, it needs at least 10 images and none of the texts can be in Aozora Bunko format. JPEG / PNG / WebP / GIF) | ✅ |
| DRM-protected EPUB | ❌ |
| PDF, `.azw` and `.mobi`, `.cbr` (RAR) | ❌ |

</details>

## 🛠️ Development

[CONTRIBUTING.md](CONTRIBUTING.md) covers building from source, the development workflow, the app’s architecture, CI checks, and how to build the project page (`site/`).

## 🤝 Contributing

Use the [Issues](https://github.com/hayatedayon/hayate-reader/issues/new/choose) templates to report bugs or request features.
Reports from macOS users and details about EPUB files that render incorrectly are also welcome.

We accept pull requests with code changes from collaborators only.
See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## 🧩 The Hayate family

| | App | What it does |
| :---: | --- | --- |
| <img src="src-tauri/icons/128x128.png" width="40" alt=""> | **Hayate Reader** (this repository) | EPUB and comic reader with Japanese vertical text support. Read your books |
| <img src="https://raw.githubusercontent.com/hayatedayon/hayate-library/main/icons/128x128.png" width="40" alt=""> | **[Hayate Library](https://github.com/hayatedayon/hayate-library)** | A bookshelf for your e-book library or folders of books. Find a book and open it in your reader |

## 📄 License

The source code is available under the [MIT License](LICENSE) (© hayatedayon).

The app name, logo and icon fall outside the scope of the MIT License.
If you distribute a version with changes to its appearance or features without permission to use the official name or icon, change the name, icon and app identifier.
See [TRADEMARKS.md](TRADEMARKS.md) for the full terms. It ships with the installers and portable builds.

<details>
<summary>Bundled software and licenses</summary>

The main dependencies — [Tauri](https://github.com/tauri-apps/tauri), [Preact](https://github.com/preactjs/preact), [zip](https://github.com/zip-rs/zip2), [quick-xml](https://github.com/tafia/quick-xml), [rayon](https://github.com/rayon-rs/rayon), and [serde](https://github.com/serde-rs/serde) — are distributed under the MIT or Apache-2.0 licenses.

See [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) or the app’s **Licenses** screen for the copyright notices and license texts of bundled software.
The file ships with the installers and portable builds.
Its location depends on the package.

- Windows: the app’s installation folder
- macOS: `Hayate Reader.app/Contents/Resources`
- Linux (deb and rpm): `/usr/lib/Hayate Reader`
- Portable builds: next to the executable

The Linux AppImage includes system libraries such as WebKitGTK. Their licenses are in the AppImage and in `BUNDLED_LIBRARIES.txt` attached to the release. Their source code is in the release’s `*_linux-x64-appimage-sources.tar`.

</details>

Operating system and software names mentioned here are trademarks or registered trademarks of their respective owners.
