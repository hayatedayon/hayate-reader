"""Hayate Reader の紹介ページの中身 (build.py が骨組みを作る)。文言は README.md・README.en.md から取る"""

from build import ph, ph_html, band, series_section, story, figure, kbd, keys_table, link_list, more, speed_section

FONT_DIRS = ["public/fonts/DokushoUD"]
REPOSITORY = "https://github.com/hayatedayon/hayate-reader"
LIBRARY = "https://hayatedayon.github.io/hayate-library/"
FONTS = "https://hayatedayon.github.io/dokusho-ud-fonts/"

APP = {
    "name": "Hayate Reader",
    "pages": "https://hayatedayon.github.io/hayate-reader/",
    "repository": REPOSITORY,
    "releases": f"{REPOSITORY}/releases/latest",
    "icon": "src-tauri/icons/32x32.png",
    # 「製品の画面で語る」骨組み (build.py)。差し色は青 (文字とのコントラスト比は明暗とも 4.5:1 以上。ボタンの地と文字も)
    "layout": "showcase",
    "key": "reader",
    "wordmark_accent": "#3b7bff",
    "accent": {"light": {"accent": "#1f4fd6", "btn_bg": "#1f4fd6", "btn_ink": "#ffffff"},  # アイコンの暗い面の青。和紙の地・帯・カードの上で 5.3:1 以上、白い文字は 6.7:1
               "dark": {"accent": "#5f93ff", "btn_bg": "#5f93ff", "btn_ink": "#0b1020"}},  # アイコンの明るい面 #3b7bff より少し明るい。墨の地・帯・カードの上で 5.3:1 以上
    "series": [
        {"key": "reader", "icon": "series-reader.svg", "name": "Hayate Reader", "url": {"ja": "https://hayatedayon.github.io/hayate-reader/", "en": "https://hayatedayon.github.io/hayate-reader/en/"}},
        {"key": "library", "icon": "series-library.svg", "name": "Hayate Library", "url": {"ja": LIBRARY, "en": LIBRARY + "en/"}},
        {"key": "fonts", "name": {"ja": "読書 UD", "en": "Dokusho UD"}, "url": {"ja": FONTS, "en": FONTS + "en/"}},
    ],
    # スクリーンショットから切り出す画像 (box は x, y, 幅, 高さ。元の画素のまま) と、ページの OGP 画像 (1200x630)
    "crops": {
        # "dark" がある切り出しは、明暗で替わる 1 組 ("src" が明るいテーマ、"dark" が暗いテーマ。同じ本・位置・切り出し)。
        # マーカーはセピアのテーマそのものを見せる画面なので、1 枚のまま
        "vertical": {"src": "docs/screenshot-neko-light.png", "dark": "docs/screenshot-neko-dark.png", "box": (780, 60, 600, 400), "name": "crop-vertical.webp"},
        "markers": {"src": "docs/screenshot-sepia.png", "box": (0, 80, 1200, 800), "name": "crop-markers.webp"},
        "display": {"src": "docs/screenshot-alice-light.png", "dark": "docs/screenshot-alice-dark.png", "box": (760, 0, 680, 453), "name": "crop-display.webp"},
        "illust": {"src": "docs/screenshot-illustrated-light.png", "dark": "docs/screenshot-illustrated-dark.png", "box": (130, 90, 1140, 760), "name": "crop-illust.webp"},
        "comic": {"src": "docs/screenshot-comic-light.png", "dark": "docs/screenshot-comic-dark.png", "box": (0, 90, 1440, 755), "name": "crop-comic.webp"},
    },
    "og": {"src": "docs/screenshot-dark.png", "box": (0, 72, 1440, 756), "name": "og.jpg",
           "alt": {"ja": "Hayate Reader で夏目漱石『吾輩は猫である』を縦書きの見開きで表示した画面",
                   "en": "Hayate Reader showing Natsume Soseki's I Am a Cat as a vertical two-page spread"}},
    "image_sources": {
        "neko": {"light": "docs/screenshot-neko-light.png", "dark": "docs/screenshot-neko-dark.png"},  # 最初の画面の写真
        "library": {"light": "docs/library-detail-light.webp", "dark": "docs/library-detail-dark.webp"},  # Hayate Library の詳細の画面 (Library の画面を WebP にしたもの)
    },
    "alt": {
        # 明暗で替わる写真の alt は、明るいテーマと暗いテーマで同じ内容 (テーマの名前は書かない)
        "neko": {"ja": "夏目漱石『吾輩は猫である』を縦書きの見開きで表示した Hayate Reader の画面。ルビが付いている",
                 "en": "Hayate Reader showing Natsume Soseki's I Am a Cat as a vertical two-page spread, with ruby"},
        "sepia": {"ja": "セピアのテーマ。本文に引いたマーカーと、サイドバーのマーカーの一覧が見える",
                  "en": "The sepia theme, with markers drawn in the text and the list of markers in the sidebar"},
        "light": {"ja": "横書きの英語の本『不思議の国のアリス』を、ライトテーマの見開きで表示した画面",
                  "en": "A horizontal English book, Alice's Adventures in Wonderland, in a two-page spread in the light theme"},
        "vertical": {"ja": "縦書きの本文。『吾輩は猫である』の題と、振り仮名（ルビ）の付いた文",
                     "en": "Vertical text: the title of I Am a Cat and sentences with ruby readings"},
        "markers": {"ja": "セピアのテーマで、本文に引いた 2 色のマーカーと、サイドバーのマーカーの一覧",
                    "en": "The sepia theme, with two colors of markers in the text and the list of markers in the sidebar"},
        "comic": {"ja": "刀を振るう少女と龍を描いた漫画を、右から左の見開きで表示した画面",
                  "en": "A right-to-left manga spread showing a girl wielding a sword and a dragon"},
        "illust": {"ja": "テニエルの挿し絵（白うさぎ）が本文の中に入った『不思議の国のアリス』の画面",
                   "en": "Alice's Adventures in Wonderland with Tenniel's illustration of the White Rabbit inside the text"},
        "library": {"ja": "Hayate Library の詳細。『吾輩は猫である』を Hayate Reader で続きから読むボタンと、しおり・メモ・マーカーの一覧",
                    "en": "The details in Hayate Library: a button that continues I Am a Cat in Hayate Reader, and the list of bookmarks, notes and markers"},
        "display": {"ja": "表示のパネル。文字サイズ、テーマ、行間、フォントを選べる",
                    "en": "The display panel, where you choose font size, theme, line spacing and font"},
    },
    "text": {
        "ja": {
            "name": "Hayate Reader",
            "series_label": "Hayate シリーズ",
            "kind": "EPUB・コミック・|青空文庫リーダー",
            "headline": "<span>日本語の|縦書きを、</span><span>きれいに、|軽快に|読む。</span>",
            "points": ["縦書きと|ルビに対応", "ネットワーク通信を|しない", "Windows・macOS・|Linux で動く", "無料で|使える"],
            "dl_os": {"win": ("Windows 用をダウンロード", "Windows 10 以降"), "mac": ("macOS 用をダウンロード", "macOS 10.15 以降"),
                      "linux": ("Linux 用をダウンロード", "glibc 2.35 以降、WebKitGTK 4.1")},
            "keys_h": "キーボードの|操作",
            "stats_h": "測った|速さ",
            "stats": [
                ("大きな本を開く", "0.62", " s", "約 225 MB のコミック（CBZ）を開いて、最初のページが表示されるまで"),
                ("ページ数を数える", "1.20", " s", "『吾輩は猫である』の同じ抜粋を 30 章分収めた縦書きの EPUB を開き、総ページ数が確定するまで（既定の表示設定）"),
            ],
            "stats_note": "Hayate Reader 0.1.0 のリリースビルドを、Linux の仮想マシン（6 スレッド、約 3.0 GHz、メモリ 12 GB）で測りました。ファイルがキャッシュにある状態で各 5 回測った中央値です。",
            "other_os": "ほかの OS",
            "sign": "署名のないインストーラの開き方と、ファイルの確かめ方",
            "title": "Hayate Reader - 縦書きを読める EPUB・コミック・青空文庫リーダー",
            "description": "日本語の縦書きを、きれいに、軽快に読める EPUB・コミック・青空文庫リーダー。Windows・macOS・Linux 対応。",
            "tagline": "<span>日本語の縦書きを、</span><span>きれいに、</span><span>軽快に読める</span> <span>EPUB・コミック・青空文庫リーダー</span>",
            "sub": "EPUB、青空文庫のテキスト、コミック（CBZ）を、Windows・macOS・Linux で読めます。ネットワーク通信はしません。",
            "hero": "neko",
            "download": "ダウンロード",
            "download_note": "最新のリリースが GitHub で開きます",
            "github": "GitHub のリポジトリ",
            "skip": "本文へ",
            "footer": (
                '<p>ソースコードのライセンスは <a href="' + REPOSITORY + '/blob/main/LICENSE">MIT</a> です。'
                '「Hayate Reader」の名称とロゴ・アイコンは MIT ライセンスの対象ではありません。改変したものを配布するときは、名称とアイコンを変えてください'
                '（<a href="' + REPOSITORY + '/blob/main/TRADEMARKS.md">TRADEMARKS.md</a>）。</p>'
                '<p>画面は夏目漱石『吾輩は猫である』、ルイス・キャロル『不思議の国のアリス』とジョン・テニエルの挿し絵（いずれもパブリックドメイン）です。『見開きサンプル』の漫画は AI で生成しました。</p>'
                '<p>このページの文字は <a href="' + FONTS + '">読書 UD</a> で組んでいます（<a href="assets/fonts/OFL.txt">SIL Open Font License 1.1</a>）。</p>'),
        },
        "en": {
            "name": "Hayate Reader",
            "series_label": "The Hayate series",
            "kind": "An EPUB, comic and Aozora Bunko reader",
            "headline": "Beautiful Japanese vertical text in a fast reader.",
            "points": ["Vertical text and ruby", "No network connections", "Runs on Windows, macOS and Linux", "Free to use"],
            "dl_os": {"win": ("Download for Windows", "Windows 10 or later"), "mac": ("Download for macOS", "macOS 10.15 or later"),
                      "linux": ("Download for Linux", "glibc 2.35 or later, WebKitGTK 4.1")},
            "keys_h": "Keyboard shortcuts",
            "stats_h": "Measured speed",
            "stats": [
                ("Open a large book", "0.62", " s", "From opening a roughly 225 MB comic (CBZ) until the first page appears"),
                ("Count pages", "1.20", " s", "From opening a vertical EPUB that repeats an excerpt from I Am a Cat across 30 chapters until the total page count appears, with default display settings"),
            ],
            "stats_note": "Measured with a release build of Hayate Reader 0.1.0 on a Linux virtual machine with 6 CPU threads at about 3.0 GHz and 12 GB of RAM. Times are medians of 5 runs per task with files already cached.",
            "other_os": "Other operating systems",
            "sign": "Opening an unsigned installer, and verifying the files",
            "title": "Hayate Reader - beautiful Japanese vertical text in a fast reader",
            "description": "A fast reader with beautiful Japanese vertical typesetting for EPUB, comics and Aozora Bunko text. For Windows, macOS and Linux.",
            "tagline": "<span>A fast reader with beautiful Japanese vertical typesetting</span> <span>for EPUB, comics and Aozora Bunko text</span>",
            "sub": "Read EPUB, Aozora Bunko text and comics (CBZ) on Windows, macOS and Linux. The app makes no network connections.",
            "hero": "neko",
            "download": "Download",
            "download_note": "Opens the latest release on GitHub",
            "github": "Repository on GitHub",
            "skip": "Skip to content",
            "footer": (
                '<p>The source code is under the <a href="' + REPOSITORY + '/blob/main/LICENSE">MIT license</a>. '
                'The name "Hayate Reader" and its logo and icon are not covered by it. If you distribute a modified version, change the name and the icon '
                '(<a href="' + REPOSITORY + '/blob/main/TRADEMARKS.md">TRADEMARKS.md</a>).</p>'
                '<p>The screens show Natsume Soseki\'s I Am a Cat and Lewis Carroll\'s Alice\'s Adventures in Wonderland with John Tenniel\'s illustrations (both in the public domain). The sample manga artwork is AI-generated.</p>'
                '<p>This page is set in <a href="' + FONTS + 'en/">Dokusho UD</a> (<a href="../assets/fonts/OFL.txt">SIL Open Font License 1.1</a>).</p>'),
        },
    },
}


def features(lang: str) -> list[tuple[str, str]]:
    if lang == "ja":
        return [
            ("縦書きを|そのまま",
             "EPUB のメタデータから縦書き・右綴じを自動で判定します。ルビ、縦中横、縦書き用の括弧や句読点にも対応しています。"
             "青空文庫のテキスト（<code>.txt</code>と、それを入れた <code>.zip</code>）も、ルビや見出し、傍点、字下げを読み取って縦書きで表示します。"
             "注の番号を押すと、ページを離れずにその場で注を読めます。" + kbd("v") + " キーで、縦書きの本を横書きで、横書きの本を縦書きで読むこともできます（本ごとに覚えます）。"
             "章は必要になったときに読み込み、次のページを裏で先読みするので、ページ送りが滑らかです。"),
            ("読みやすさを|自分好みに",
             "ライト・ダーク・セピア（既定は「自動」で、システムの設定に合わせます）に加えて、背景色・文字色・リンク色を選んで自分のテーマを作れます。"
             "文字サイズ（12〜32px）、行間、ページの幅、余白、見開きの中央の余白、文字間、ルビの表示、見開き / 1 ページ表示も選べます。"
             "今の表示に名前を付けて保存し、1 回押すだけで切り替えることもできます。"
             "フォントは読書 UD明朝（既定）・読書 UDゴシック・倫明朝に加えて、この端末にインストールされているものから選べます。"),
            ("キーボードで|快適に",
             "表に載せていない操作もあります。画面の端のクリックと、タッチ画面のスワイプでも、ページを送れます。"
             "目次、位置スライダー（読み終えるまでの目安つき）、フルスクリーン表示も備えています。"),
            ("マーカーと|読書メモ",
             "本文をマウスでなぞると、4 色のマーカーを引いたり、コピーしたりできます。マーカーとしおりにはメモを添えられ、サイドバーから一覧で読み返せます。"
             "しおり・メモ・マーカーはまとめて Markdown に書き出せます。ほかの本をたくさん読んでも消えず、本のファイルを移動しても付いていきます。"
             "同期に使うフォルダを選ぶと、アプリはそこに記録を書き、利用中の同期サービスがほかの端末にコピーします。同期の対象は読書位置・しおり・メモ・マーカーなどです。Hayate 専用の同期サーバーはありません。"),
            ("コミックも",
             "画像を ZIP にまとめたコミック（<code>.cbz</code>）も開けます。ページは右から左へめくり、横長のウィンドウでは見開きで表示します。"
             "<code>ComicInfo.xml</code> があれば題名・著者・綴じ方向を読み取ります。"
             "数百 MB の漫画でも、ZIP の中央ディレクトリ（書庫の中のファイルの一覧）だけを読んで開きます。"),
        ]
    return [
        ("Vertical text, as written",
         "Vertical writing and right-to-left binding are detected from the EPUB metadata. Ruby, tate-chu-yoko and vertical brackets and punctuation are supported. "
         "Aozora Bunko text (<code>.txt</code>, or a <code>.zip</code> containing one) is shown vertically too, with its ruby, headings, emphasis dots and indents. "
         "Select a note number to read the note without leaving the page. Press " + kbd("v") + " to read a vertical book horizontally, or the reverse; the choice is remembered per book. "
         "Chapters load when they are needed and the next page is prepared in the background, so page turns stay smooth."),
        ("Make it readable your way",
         "Light, dark and sepia themes (the default follows the system), or build your own from background, text and link colors. "
         "Set the font size (12 to 32 px), line spacing, page width, margins, the gutter between pages, character spacing, ruby and spread or single-page view. "
         "Save the current settings under a name and switch with one press. "
         "Fonts are Dokusho UD Mincho (default), Dokusho UD Gothic, Rin Mincho, or any font installed on your device."),
        ("Comfortable on the keyboard",
         "Some actions are not in the table. Clicking the edge of the screen, or swiping on a touch screen, also turns pages. "
         "There are also a table of contents, a position slider with an estimate of the time left, and full screen."),
        ("Markers and reading notes",
         "Drag over text to draw a marker in one of four colors, or to copy it. Markers and bookmarks can carry notes, and the sidebar lists them for re-reading. "
         "Export bookmarks, notes and markers together as Markdown. They stay after you read many other books and follow the file if you move it. "
         "When you choose a sync folder, the app writes its records there and your file sync service copies them to your other devices. Reading positions, bookmarks, notes and markers can all be synced this way. Hayate has no sync server of its own."),
        ("Comics too",
         "Opens CBZ comics (<code>.cbz</code>). Pages turn from right to left, and a wide window shows a two-page spread. "
         "If <code>ComicInfo.xml</code> is present, the title, author and reading direction are taken from it. "
         "A comic of several hundred megabytes still opens quickly, because only the ZIP central directory (the list of files in the archive) is read."),
    ]




# 特長のカードの 1 行 (日本語は tsuzuri で一文ずつ書いた。記録は作業の外の copy/reader-landing.md.tsuzuri)。
# 長い説明 (features の段落) は、カードの <details> に今の文のまま入れる
CARD_LINES = {
    "ja": ["ルビも|縦中横も、|本の組みどおりに|表示します。",
           "テーマ・文字サイズ・|行間・フォントを、|好みに合わせて|選べます。", "矢印・Space・|Vim 配列でめくり、|しおりや|メモもキーで|付けられます。",
           "本文に 4 色の|マーカーを引き、|メモを添えて|読み返せます。", "CBZ を|右から左へめくり、|横長のウィンドウでは|見開きで|読めます。"],
    "en": ["Ruby and tate-chu-yoko are shown as the book sets them.",
           "Choose the theme, font size, line spacing and font to suit you.", "Turn pages with arrows, Space or Vim keys, and add bookmarks and notes from the keyboard.",
           "Draw markers in four colors, add notes, and read them again.", "Turn CBZ pages from right to left, and read a spread in a wide window."],
}

# 要点 (#say) の詳細。ほかの項目には付けない
SAY_MORE = {
    "ja": {1: "<p>アプリはネットワーク通信を行わず、読書の記録を送信しません。同期に使うフォルダを選ぶと、アプリはそこに記録を書き、利用中の同期サービスがほかの端末にコピーします。Hayate 専用の同期サーバーはありません。更新確認や利用統計の送信はなく、本文の JavaScript も実行しません。</p>",
           2: "<p>Tauri と Rust によるデスクトップアプリです。Windows・macOS・Linux 向けのインストーラを配布しています。"
              "<code>.epub</code>・<code>.cbz</code> をダブルクリックするだけで開け、ウィンドウは前回閉じたときの大きさと位置で開きます。"
              "画面は日本語と英語に対応しています。</p>"},
    "en": {1: "<p>The app makes no network connections and does not send reading records. When you choose a sync folder, the app writes its records there and your file sync service copies them to your other devices. Hayate has no sync server of its own. There are no update checks and no usage statistics, and JavaScript inside books never runs.</p>",
           2: "<p>A desktop app built with Tauri and Rust. Installers are provided for Windows, macOS and Linux. "
              "Double-click an <code>.epub</code> or <code>.cbz</code> to open it; the window opens at the size and position of the last session. "
              "The interface is in Japanese and English.</p>"},
}

ILLUST = {
    "ja": ("挿し絵も|本の組みどおりに", "挿し絵は|本文の中に並び、|押すと|拡大して|見られます。",
           "<p>挿し絵を押すと拡大して表示し、ホイールかタッチパッドのピンチでカーソルの位置を中心に拡大・縮小、ドラッグで移動、ダブルクリックで画面に合わせた大きさと原寸を切り替え、" + kbd("Esc") + " か画像の外のクリックで閉じます。</p>"
           "<p>ZIP をテキストとして開くと、注記が指す同じ ZIP 内の挿絵（JPEG・PNG・WebP・GIF）をテキストのフォルダからの相対名で探し、縦書きでも横書きでもページに収めて表示し、押すと拡大できます。</p>"),
    "en": ("Illustrations, as the book sets them", "Illustrations sit in the text, and a click enlarges them.",
           "<p>Click a picture to enlarge it. The wheel or a touchpad pinch zooms towards the pointer, dragging moves it, a double click switches between fitted and actual size, and " + kbd("Esc") + " or a click outside it closes it.</p>"
           "<p>When reading text in a zip, illustration notes also show JPEG, PNG, WebP and GIF pictures from the same zip. They fit the page in vertical and horizontal text, and clicking one enlarges it.</p>"),
}

KEYS = {
    "ja": [(["←", "→", "Space", "PageUp", "PageDown"], "ページをめくる"), (["h", "j", "k", "l", "gg", "G"], "Vim 配列でページを送る"),
           (["b"], "しおりを挟む"), (["m"], "メモを書く"), (["Backspace"], "直前の位置へ戻る"), (["Ctrl+F"], "本文を検索する"),
           (["f"], "リンクと注の番号を選ぶ"), (["?"], "操作の一覧を開く"), (["v"], "縦書きと横書きを切り替える")],
    "en": [(["←", "→", "Space", "PageUp", "PageDown"], "Turn pages"), (["h", "j", "k", "l", "gg", "G"], "Turn pages with Vim keys"),
           (["b"], "Add a bookmark"), (["m"], "Write a note"), (["Backspace"], "Return to the previous position"), (["Ctrl+F"], "Search the text"),
           (["f"], "Pick links and note numbers"), (["?"], "Open the list of keys"), (["v"], "Switch between vertical and horizontal")],
}


def fmt_lists(ok: list[str], ng: list[str], h_ok: str, h_ng: str) -> str:
    """開ける形式と開けない形式の 2 つの短い一覧 (表にしない。「対応／非対応」の列を繰り返さないため)"""
    def one(h: str, xs: list[str]) -> str:
        return f"<div><h3>{ph(h)}</h3><ul>" + "".join(f"<li>{x}</li>" for x in xs) + "</ul></div>"
    return f'<div class="fmt">{one(h_ok, ok)}{one(h_ng, ng)}</div>'


# 詳細を開いたときに分かる内容。特長の添字は features と同じ。
DETAIL_LABELS = {
    "ja": (
        "注の読み方と縦書き・横書きの切り替え",
        "表示設定の保存と切り替え",
        "画面の端やスワイプでめくる方法",
        "しおり・メモ・マーカーの書き出しと同期",
        "対応するコミックの形式とページのめくり方",
        "更新確認と利用統計の扱い",
        "本のファイルからの起動と表示言語",
        "挿し絵の拡大・縮小と移動",
    ),
    "en": (
        "Reading notes and switching text direction",
        "Saving and switching display settings",
        "Turning pages by tapping or swiping",
        "Exporting and syncing bookmarks, notes and markers",
        "Supported comic format and page turns",
        "Update checks and usage statistics",
        "Opening book files and supported interface languages",
        "Zooming and panning illustrations",
    ),
}


def download_buttons(lang: str, links: bool = True) -> str:
    """OS に合った主ボタン (JavaScript が見せる。無いとき・判定できないときは「ダウンロード」のまま) と、ほかの OS への案内"""
    t = APP["text"][lang]
    os_btns = "".join(
        f'<a class="btn dl-os" data-os="{k}" href="{APP["releases"]}" hidden>{name}<small>{req}</small></a>'
        for k, (name, req) in t["dl_os"].items())
    default = f'<a class="btn dl-default" href="{APP["releases"]}">{t["download"]}</a>'
    extra = f'<a href="#other-os">{t["other_os"]}</a>' if links else ""
    return (f'<div class="actions">{default}{os_btns}{extra}</div>'
            f'<p class="dl-note">{t["download_note"]}</p>')


def main_showcase(lang: str, imgs: dict) -> str:
    ja = lang == "ja"
    t = APP["text"][lang]
    feats = features(lang)  # 0 縦書き 1 表示 2 キー 3 マーカー 4 コミック
    lines = CARD_LINES[lang]
    detail = DETAIL_LABELS[lang]

    def shot(key: str, caption: str = "") -> str:
        return figure(imgs[key], caption, "", lazy=True)

    hero = (f'<section class="band hero-band"><div class="wrap"><p class="eyebrow"><img src="{{base}}assets/series-reader.svg" width="112" height="112" alt=""><span>Hayate <span class="wordmark-accent">Reader</span></span></p>'
            f'<h1>{ph_html(t["headline"])}</h1><p class="sub kind">{ph(t["kind"])}</p>{download_buttons(lang)}'
            f'{figure(imgs[APP["text"][lang]["hero"]], "", "hero-shot", lazy=False)}</div></section>')

    # 写真のある特長はすべて「1 節 1 つの話」(大きな題・短い説明・大きな画面、左右を入れ替える)
    def feat_story(i: int, img: str, rev: bool, caption: str = "") -> str:
        h, body = feats[i]
        return story(h, lines[i], shot(img, caption), more(detail[i], f"<p>{body}</p>"), rev)
    il_h, il_line, il_detail = ILLUST[lang]
    illust = story(il_h, il_line, shot("illust"), more(detail[7], il_detail), False)
    credit = ('『見開きサンプル』の漫画は AI で生成しました。' if ja
              else 'The artwork in this sample manga is AI-generated.')
    rows = (feat_story(0, "vertical", False) + feat_story(3, "markers", True) + illust
            + feat_story(1, "display", True) + feat_story(4, "comic", False, credit))
    say = '<ul class="say">' + "".join(
        f"<li>{ph(x)}{more(detail[k + 4], SAY_MORE[lang][k]) if k in SAY_MORE[lang] else ''}</li>" for k, x in enumerate(t["points"])) + "</ul>"
    parts = [hero, band("", say, "say"), band("特長" if ja else "Features", rows, sub="Features")]

    # キーボード: 文章ではなくキーの絵で見せる。今の説明の文は <details> に残す
    keys = keys_table(KEYS[lang])
    kh, kbody = feats[2]
    keybox = (f'<div class="keybox"><div><p class="intro">{ph(lines[2])}</p>'
              f'{more(detail[2], "<p>" + kbody + "</p>")}</div>{keys}</div>')
    parts.append(band(t["keys_h"], keybox, "keys", sub="Keyboard"))
    parts.append(speed_section(t["stats_h"], t["stats"], t["stats_note"]))

    sample = ('<div class="frame sample" aria-hidden="true"><div class="tate" lang="ja"><p><ruby>吾輩<rt>わがはい</rt></ruby>は猫である。</p><p>名前はまだ無い。</p>'
              '<p>どこで生れたかとんと<ruby>見当<rt>けんとう</rt></ruby>がつかぬ。</p></div></div>')
    if ja:
        text = ('<p>Hayate Reader は、本を読むためのフォント<a href="' + FONTS + '">読書 UD明朝・読書 UDゴシック</a>を同梱しています。'
                'モリサワの BIZ UD明朝・BIZ UDゴシックを元に、欧字だけを同じデザインのプロポーショナルな BIZ UDP の字にしたフォントです。</p>'
                '<p>仮名と約物は全角のマス目に並び、欧字は字幅に応じて組まれます。どの端末でも同じ字形で読めます。見本は、このページに読み込んだ読書 UD明朝です。</p>')
        fonts_sec = ("文字は|読書 UD", f'<div class="split"><div>{text}</div><div>{sample}</div></div>')
        lib = ('<p>Hayate Library は、電子書籍のライブラリや本のフォルダを、速く探せる本棚にするアプリです。本を探して選ぶと、Hayate Reader が開きます。</p>'
               '<p>Reader で読んだ本は、どこまで読んだかが Library の表紙に出て、詳細の「続きを読む」からその位置で開けます。Reader で付けたしおり・メモ・マーカーも Library の詳細に並び、押すとその位置から開きます。'
               '同期に使うフォルダを選ぶと、アプリはそこに記録を書き、利用中の同期サービスがほかの端末にコピーします。</p>'
               '<p><a href="' + LIBRARY + '">Hayate Library の紹介ページ</a></p>')
        lib_sec = ("Hayate Library と|使う", f'<div class="split lib"><div class="prose">{lib}</div>{figure(imgs["library"], "", "")}</div>')
        fmt_sec = ("対応|形式", fmt_lists([
            "コピー保護（DRM）のない EPUB 2・EPUB 3",
            "リフロー型・固定レイアウト（pre-paginated）",
            "縦書き（vertical-rl）・右綴じ、縦書きと横書きの切り替え",
            "テキスト（<code>.txt</code>、または <code>.txt</code> が 1 つの <code>.zip</code>。青空文庫形式でなくても可）",
            "コミック（<code>.cbz</code>、または画像を入れた <code>.zip</code>）",
        ], [
            "DRM 付き EPUB",
            "PDF、<code>.azw</code>・<code>.mobi</code>、<code>.cbr</code>（RAR）",
        ], "開ける|形式", "開けない|形式"))
        head, rows = ["OS", "ファイル", "必要環境"], [
            ("win", "Windows（x64）", "<code>.msi</code> または <code>.exe</code>", "Windows 10 以降"),
            ("win", "Windows（32bit）", "名前に <code>x86</code> が付いた <code>.msi</code> または <code>.exe</code>", "Windows 10（32bit 版）"),
            ("mac", "macOS（Apple Silicon）", "<code>.dmg</code>", "macOS 10.15 以降"),
            ("mac", "macOS（Intel）", "<code>.dmg</code>", "macOS 10.15 以降"),
            ("linux", "Linux（x64）", "<code>.deb</code>・<code>.rpm</code>・<code>.AppImage</code>", "glibc 2.35 以降（Ubuntu 22.04 相当）、WebKitGTK 4.1"),
            ("win linux", "Windows・Linux（インストール不要）", "<code>…-portable.zip</code>・<code>…-portable.tar.gz</code>", "上と同じ"),
        ]
        mac_choice = '<p class="note">「この Mac について」で「チップ」が Apple M シリーズなら Apple Silicon 用、「プロセッサ」が Intel なら Intel 用を選びます。</p>'
        verify = ('<p>ダウンロードしたファイルが壊れていないかは、添付の <code>SHA256SUMS.txt</code> に載っている値と比べて確かめられます。'
                  'GitHub Actions がこのリポジトリからビルドしたファイルかどうかは、<code>gh attestation verify</code> で確かめられます。'
                  '確認の手順は <a href="' + REPOSITORY + '/blob/main/SECURITY.md">SECURITY.md</a> にあります。部品表（SBOM）も添付しています。</p>'
                  '<p>現在のリリースはコード署名を行っていないため、初回起動時に OS の確認画面が表示されます。macOS は「システム設定」の「プライバシーとセキュリティ」で「このまま開く」を、Windows は確認の画面で「詳細情報」から「実行」を選びます。</p>')
        tested = '<p class="note">Linux（Wayland）と Windows（64bit・32bit）は実機で動作を確認しています。macOS 版は CI でビルドとテストを行っていて、実機での動作確認はこれからです。</p>'
        dl_h, series_h = "ダウンロードと|対応 OS", "Hayate シリーズ"
        series_links = link_list([
            (APP["pages"], "Hayate Reader", "このページ"),
            (LIBRARY, "Hayate Library", "本棚。|本を探して、|お使いのリーダーで|開く"),
            (FONTS, "読書 UD", "本を読むための|フォント。|Reader が|同梱しています"),
            (REPOSITORY, "GitHub", "ソース、リリース、Issue"),
        ])
    else:
        text = ('<p>Hayate Reader bundles <a href="' + FONTS + 'en/">Dokusho UD Mincho and Dokusho UD Gothic</a>, fonts for reading books. '
                'They are Morisawa\'s BIZ UDMincho and BIZ UDGothic with only the Latin letters taken from BIZ UDP, the proportional version of the same design.</p>'
                '<p>Kana and punctuation sit on a full-width grid, and Latin letters have their own widths. The same glyphs appear on every device. '
                'The sample is Dokusho UD Mincho as loaded by this page.</p>')
        fonts_sec = ("Set in Dokusho UD", f'<div class="split"><div>{text}</div><div>{sample}</div></div>')
        lib = ('<p>Hayate Library turns an ebook library or a plain folder of books into a shelf you can search quickly. Pick a book there and Hayate Reader opens it.</p>'
               '<p>For books read in Reader, the cover in Library shows how far you got, and "Continue reading" in the details opens the book at that spot. '
               'Bookmarks, notes and markers made in Reader are listed in the details too, and selecting one opens the book at its position. '
               'When you choose a sync folder, the app writes its records there and your file sync service copies them to your other devices.</p>'
               '<p><a href="' + LIBRARY + 'en/">Hayate Library</a> (the project page)</p>')
        lib_sec = ("Use it with Hayate Library", f'<div class="split lib"><div class="prose">{lib}</div>{figure(imgs["library"], "", "")}</div>')
        fmt_sec = ("Supported formats", fmt_lists([
            "EPUB 2 and EPUB 3 books without copy protection (DRM)",
            "Reflowable and fixed layout (pre-paginated)",
            "Vertical writing (vertical-rl) and right-to-left binding, and switching between vertical and horizontal",
            "Text (<code>.txt</code>, or a <code>.zip</code> with one <code>.txt</code>; Aozora Bunko markup is optional)",
            "Comics (<code>.cbz</code>, or a <code>.zip</code> of images)",
        ], [
            "EPUB with DRM",
            "PDF, <code>.azw</code> and <code>.mobi</code>, <code>.cbr</code> (RAR)",
        ], "Formats it opens", "Formats it does not open"))
        head, rows = ["OS", "File", "Requirements"], [
            ("win", "Windows (x64)", "<code>.msi</code> or <code>.exe</code>", "Windows 10 or later"),
            ("win", "Windows (32-bit)", "<code>.msi</code> or <code>.exe</code> with <code>x86</code> in the name", "Windows 10 (32-bit)"),
            ("mac", "macOS (Apple Silicon)", "<code>.dmg</code>", "macOS 10.15 or later"),
            ("mac", "macOS (Intel)", "<code>.dmg</code>", "macOS 10.15 or later"),
            ("linux", "Linux (x64)", "<code>.deb</code>, <code>.rpm</code>, <code>.AppImage</code>", "glibc 2.35 or later (Ubuntu 22.04 equivalent), WebKitGTK 4.1"),
            ("win linux", "Windows and Linux (no installation)", "<code>...-portable.zip</code>, <code>...-portable.tar.gz</code>", "Same as above"),
        ]
        mac_choice = '<p class="note">In “About This Mac,” choose the Apple Silicon download if Chip shows an Apple M-series chip, or the Intel download if Processor shows Intel.</p>'
        verify = ('<p>Check for a corrupted download by comparing its checksum with the attached <code>SHA256SUMS.txt</code>. '
                  'Use <code>gh attestation verify</code> to check that GitHub Actions built the file from this repository. '
                  'See <a href="' + REPOSITORY + '/blob/main/SECURITY.md">SECURITY.md</a> for both checks. An SBOM (software bill of materials) is attached too.</p>'
                  '<p>The current releases are not code-signed, so your OS shows a confirmation screen on first launch. On macOS, choose "Open Anyway" in System Settings under Privacy and Security. On Windows, choose "More info" and then "Run anyway".</p>')
        tested = '<p class="note">Linux (Wayland) and Windows (64-bit and 32-bit) have been tested on real machines. The macOS build is built and tested in CI, but has not yet been tried on a real Mac.</p>'
        dl_h, series_h = "Download and requirements", "The Hayate series"
        series_links = link_list([
            (APP["pages"] + "en/", "Hayate Reader", "This page"),
            (LIBRARY + "en/", "Hayate Library", "A shelf for your books. Find a book and open it in your reader"),
            (FONTS + "en/", "Dokusho UD", "Fonts for reading books, bundled with Reader"),
            (REPOSITORY, "GitHub", "Source, releases and issues"),
        ])

    # OS の表: 見ている人の OS の行を JavaScript が目立たせる (data-os)
    th = "".join(f'<th scope="col">{c}</th>' for c in head)
    tr = "".join(f'<tr data-os="{o}"><td>{a}</td><td data-label="{head[1]}">{b}</td><td data-label="{head[2]}">{c}</td></tr>' for o, a, b, c in rows)
    os_table = f'<div class="tbl"><table class="os-table"><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table></div>'

    parts.append(band(fonts_sec[0], fonts_sec[1], alt=True, sub="Typeface"))
    parts.append(band(fmt_sec[0], fmt_sec[1], sub="Formats"))
    dl_body = (f'<div class="dl-head">{download_buttons(lang, links=False)}</div>'
               f'<h3 class="sub-h" id="other-os">{t["other_os"]}</h3>{os_table}{mac_choice}{tested}'
               f'{more(t["sign"], verify)}')
    parts.append(band(dl_h, dl_body, "download", alt=True, sub="Download"))
    parts.append(band(lib_sec[0], lib_sec[1], sub="With Library"))  # Library と使う: ダウンロードの後ろ
    gh = f'<p class="note"><a href="{REPOSITORY}">{t["github"]}</a></p>'
    parts.append(band(series_h, series_section(APP["series"], "reader", lang, "" if ja else "../") + gh, alt=True, sub="The series"))
    return "".join(parts)
