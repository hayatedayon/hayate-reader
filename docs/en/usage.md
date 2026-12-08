# Hayate Reader User guide

[README](../../README.en.md)

## 🚀 Usage

Opening another book while the app is running replaces the book in the existing window rather than opening a second one.

When [Hayate Library](https://github.com/hayatedayon/hayate-library) opens a volume of a series, the last page offers to open the next volume if its file is available and in a format Reader can open, and so does the last page of that one, to the end of the series. When it opens a book from one of its bookmarks or highlights, the book opens there. The start screen lists what you read most recently, with how far you got. A book whose file has moved or been deleted says so and can be removed from the list.

### Reading controls

| Input | Action |
| --- | --- |
| <kbd>←</kbd> <kbd>→</kbd> | Turn the page (reversed for right-to-left books, such as vertical text) |
| <kbd>↑</kbd> <kbd>↓</kbd> | Turn the page (scroll nine tenths of a window in the one-column view; on a zoomed page, they first move what you see that way and turn the page once they reach the edge; so do <kbd>←</kbd> <kbd>→</kbd> and <kbd>h</kbd> <kbd>l</kbd>) |
| <kbd>h</kbd> <kbd>l</kbd> <kbd>k</kbd> <kbd>j</kbd> | Turn the page, as the arrow keys do (vim layout) |
| <kbd>Space</kbd> / <kbd>Shift</kbd>+<kbd>Space</kbd> | Next / previous page (on a zoomed page, read on in order: line by line, right to left or left to right, then down to the next line; the page turns after the last corner) |
| <kbd>PageDown</kbd> / <kbd>PageUp</kbd> | Next / previous page (the same as <kbd>Space</kbd> on a zoomed page) |
| <kbd>g</kbd><kbd>g</kbd> / <kbd>G</kbd>, <kbd>Home</kbd> / <kbd>End</kbd> | Jump to the start / end of the book |
| <kbd>Ctrl</kbd>+<kbd>G</kbd> | Jump to a page by number (you can also click the current page number in the position slider) |
| <kbd>b</kbd> | Bookmark the page you are on (press again to remove it; a bookmark with a note opens the note instead) |
| <kbd>m</kbd> | Write a note on the page you are on (it is listed with the bookmarks). <kbd>Ctrl</kbd>+<kbd>Enter</kbd> saves |
| <kbd>v</kbd> | Switch between vertical and horizontal text (see "Vertical or horizontal" below) |
| <kbd>p</kbd> | Switch between single page and two-page spread |
| <kbd>d</kbd> | Switch a comic or fixed-layout book between right-to-left and left-to-right page turns (remembered for each book) |
| <kbd>s</kbd> | Shift comic and other fixed-layout spreads by one page (press again to restore the original pairing; remembered for each book) |
| <kbd>w</kbd> | Switch a comic or other fixed-layout book between fitting the whole page in the window, fitting the page's width to the window, and lining the pages up in one column to read by scrolling, in that order (remembered for each book; nothing happens in a book of text) |
| <kbd>+</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | Zoom a comic or other fixed-layout page in / out / back to its original size (also <kbd>Ctrl</kbd>+wheel, a touchpad pinch, and the zoom buttons at the bottom right; drag to move what you see. Nothing happens in a book of text) |
| <kbd>?</kbd> | List the keyboard shortcuts (the settings panel opens it too) |
| <kbd>Backspace</kbd> | Go back to where you were before a jump (contents, bookmark, slider or search) |
| <kbd>f</kbd> | Select the links and note references on this page with the keyboard. A frame marks the selected one; <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> move to the next / previous in reading order (wrapping around), <kbd>Enter</kbd> opens it just as a click would (a link in the book goes there, a link outside shows its address, a note opens its window, a highlighted one opens the highlight's menu), <kbd>Esc</kbd> or <kbd>f</kbd> stops. What is selected (its kind, position and text) is shown on one line in the band at the top (where the toolbar is) and announced to screen readers. A note window or highlight menu opened this way returns to the same selection when closed with <kbd>Esc</kbd> (or its close button). Turning the page ends it |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> / <kbd>/</kbd> | Search the text (the Search tab of the sidebar). Matches are listed as they are found. Choosing a result opens its page with the words selected. Pressed while some text is selected, it puts that text (up to 100 characters) in the box and starts searching |
| <kbd>n</kbd> / <kbd>N</kbd>, <kbd>F3</kbd> / <kbd>Shift</kbd>+<kbd>F3</kbd> | Move to the next / previous search match (<kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> in the search box also steps when the query is unchanged) |
| Click the left or right edge | Turn the page |
| Swipe left or right on a touch screen | Turn the page (the way paper turns) |
| Move the cursor to the bottom edge | Show the position slider (drag it to move through the book), with the pages left in the chapter and an estimate of the time left to read |
| Drag the mouse over the text | Select it. The menu beside the selection highlights it in one of four colours, copies it, or searches this book for it (<kbd>Ctrl</kbd>+<kbd>C</kbd> copies too, <kbd>Esc</kbd> closes it). **Search this book** opens the Search tab in the sidebar and starts searching for the selected text (without the spaces and line breaks at both ends, with a line break in the middle turned into one space, and without ruby readings). A selection that runs across paragraphs works too: the space matches the break between them, whether it is a line break, an indent or both. After you go to a result, <kbd>Backspace</kbd> takes you back to where the search began. A selection of more than 100 characters does not get this button |
| Click a highlight | Change its colour, write a note on it, copy it or remove it. On the text of a link that is highlighted, the link is not followed: this menu opens instead, and "Go to link" follows it (text of the link that is not highlighted is followed with one click, as usual). The same goes for a highlighted note reference: no note window, this menu opens instead, and "Show footnote" shows the note (a note reference that is not highlighted shows its note with one click, as usual) |
| Click a note reference (`*1`, `注2`, a raised number…) | Show the note in a small window beside it, without turning the page - a note in another chapter too. "Go to note" goes to the note's page for a long one, and <kbd>Backspace</kbd> comes back. <kbd>Esc</kbd> or a click elsewhere closes it. If the reference is highlighted, the highlight's menu opens first (see "Click a highlight") |
| Click a link in the text | A link into the book (a contents page inside the book, a cross-reference such as "see chapter 3", an index, a link within the chapter) goes to that place. <kbd>Backspace</kbd> or the toolbar's back button returns to where you were before you clicked. If the destination is not in the book, a notice says so. Clicking highlighted link text opens the highlight's menu instead (see "Click a highlight" below). A link to somewhere outside the book (`https:`, `mailto:` and so on) is not opened: the app only shows the link's address above the page (with a "Copy address" button) |
| Click a picture | Enlarge it. The wheel or a touchpad pinch zooms towards the pointer, dragging moves it, a double click switches between fitted and actual size, and <kbd>Esc</kbd> or a click outside it closes it |
| Right click | Shows nothing (the webview's Reload would close the book being read). The note and search fields keep the copy and paste menu |
| Toolbar | Back to recent books, open a file, contents, bookmarks and highlights, searching the text, adding or removing a bookmark, notes, going back to where you jumped from, **Aa** (display: creating and choosing themes, vertical or horizontal text, single page or two pages, shifting spreads by one page, page-turn direction for comics and fixed-layout books, fitting a comic page to the window or its width or scrolling it as one column, font size, line height, font, a font from your computer, letter spacing, showing ruby, page width, margins, the middle margin), fullscreen, settings (language, syncing between computers, pre-render depth under Advanced, the keyboard shortcuts, licenses). While you read the buttons fade away (in fullscreen, the mouse cursor also hides while idle or turning pages with the keyboard); moving the mouse or <kbd>Tab</kbd> brings them back. In a narrow window the labels are dropped and only the icons are shown |
| <kbd>F11</kbd> | Toggle fullscreen |
| <kbd>Esc</kbd> | Close an open panel, dialog, menu or enlarged picture. If there is nothing to close, exit fullscreen |

The app version appears at the bottom of the settings panel. Click “Copy for report” to copy the app name, version, OS and CPU architecture together.

The position slider shows how many pages of the chapter are left, and about how long the chapter and the book will take. Your reading speed is learnt from how long each page stays on screen and how much text it holds, so the estimate gets closer the more you read (until then it assumes 500 characters a minute).

### Reading position, bookmarks, notes and highlights

The app remembers where you stopped reading. Opening the same book again resumes from that page (a book you finished opens from the start). The place is remembered as the character the page started with, not only as a page number, so changing the font size or the window size opens the page that holds the words you were reading. Changing the size again and again does not move you, and going back to the size you started at brings back the same page (bookmarks and going back work the same way).

Bookmarks are kept per book too, on the tab next to the table of contents. Each is listed with the section it falls in - together with the part above it when the section is only a number, as in 『こころ』 - and the first words of the page it was made on, so that two marks are never the same line twice. A bookmark can carry a note. Write one with `m`, the pen button in the toolbar, or the pen next to a bookmark in the list; the note is listed with it.

Select text with the mouse to highlight it. Like a bookmark, a highlight is kept as a place in the text rather than on a page, so it stays on the same words whatever the font or window size. The Highlights tab of the sidebar lists the words, their notes and their sections in the order of the book, and choosing one goes there. "Export notes" saves the bookmarks, notes and highlights, grouped by section, as a Markdown file wherever you choose. Highlights are painted with the CSS Custom Highlight API; an older WebKit (macOS 11 and earlier, for instance) lists them but does not colour the text.

### Vertical or horizontal

The first time you open a book, it appears in the direction specified in its file. The vertical and horizontal buttons in the **Aa** (display) panel, or the <kbd>v</kbd> key, show it the other way.

- A book turned vertical turns its pages right to left, and one turned horizontal left to right
- The choice is remembered for each book, which opens that way next time. Turning a book back to the way it asks to be read forgets the choice
- The page that opens is the one with the words you were reading. Bookmarks, notes and highlights stay where they were
- Passages the book sets horizontally (a table in a vertical book, say) are turned along with the rest
- Fixed-layout books and comics cannot be turned because the page layout is fixed

If you switch between vertical and horizontal text and reopen the same book right away, it opens in the new orientation. The same applies to the spread offset, the fixed-layout view and the page turn direction you chose just before reopening the book.

### How ZIP files are classified

A `.zip` is classified by its texts (`.txt`) and pictures. `__MACOSX` and hidden files are not counted.

- A single text in the [Aozora Bunko format](#aozora-bunko-texts) opens as an Aozora Bunko book.
- With no Aozora Bunko text and at least 10 pictures, it opens as a comic even with two or more description texts. Without texts, one picture is enough.
- A single text outside the Aozora Bunko format with fewer than 10 pictures opens just like the `.txt` itself.
- Several texts including an Aozora Bunko text, or several texts outside that format with fewer than 10 pictures, are ambiguous and cannot be opened. A ZIP with neither texts nor pictures cannot be opened either.

### Comics (CBZ)

A ZIP of pictures opens as a fixed-layout book, one picture to a page. Reader opens `.zip` files that meet the conditions above in the same way as CBZ files.

- Pages are put in the order a person reads their names (numbers as numbers: `p2` comes before `p10`). Pictures in folders count too; `__MACOSX` and hidden files do not
- The default direction is right to left, unless `ComicInfo.xml` says `<Manga>No</Manga>`, in which case it is left to right.
  For comics and other fixed-layout books, press <kbd>d</kbd> or choose **Page turn direction** in **Aa** (display) to switch between right-to-left and left-to-right page turns. Reader remembers the direction for each book.
- To read a tall page large, choose **Page size** in **Aa** (or press <kbd>w</kbd>) and pick "Fit to width". The page's width becomes the window's width, so a tall page runs past the window: move it up and down with the wheel, <kbd>↑</kbd> <kbd>↓</kbd>, <kbd>Space</kbd> or dragging, and the next page (from its top) comes after the bottom edge. Going back to the previous page starts at its bottom edge. This view shows one page at a time, so the spread setting does not apply. The choice is remembered for each book on this device (a book is recognised by its fingerprint, or by its location without one). <kbd>+</kbd> <kbd>-</kbd> zoom in both views. A book that mixes pages with chapters of text has no such choice
- To read pages one after another like a vertical-scroll comic, choose "Scroll vertically" under **Page size** in **Aa**, or press <kbd>w</kbd> (it goes through fit to window, fit to width and scrolling in turn). All the pages sit at the window's width in one column, and the wheel, <kbd>↑</kbd> <kbd>↓</kbd>, <kbd>Space</kbd> (nine tenths of a window), <kbd>PageUp</kbd> <kbd>PageDown</kbd>, a click at the left or right edge and dragging scroll it. Even in a book of several hundred pages only a few pages around the window are loaded, and the pictures of pages left behind are let go (page sizes are read in the background right after you start, so jumping far away still lands in the right place). The page under the middle of the window is "the page you are on": the position slider, the pages left, bookmarks, the reading position and the next-volume banner follow it (the first page when scrolled to the top, the last page when scrolled to the very bottom). <kbd>Home</kbd> <kbd>End</kbd>, the slider and bookmarks go to the top of that page. <kbd>+</kbd> <kbd>-</kbd>, <kbd>Ctrl</kbd>+wheel and a pinch make the page 1 to 4 times the window's width (move sideways with <kbd>←</kbd> <kbd>→</kbd>, Shift+wheel or dragging), and <kbd>0</kbd> puts it back. Spreads are not used
- Pages zoom with <kbd>+</kbd> <kbd>-</kbd> <kbd>0</kbd>, <kbd>Ctrl</kbd>+wheel and a touchpad pinch (up to 8 times the original size), and dragging moves what you see. The zoom stays when you turn the page, and the next page starts at the corner you begin reading from (the top right in a right-to-left book). While zoomed, the arrow keys (and `hjkl`) and a click at the left or right edge first move what you see that way, and turn the page once it cannot move further. <kbd>Space</kbd> and <kbd>PageDown</kbd> go in reading order (line by line) and turn the page after the last corner. Clicking a picture turns the page based on which half of the page-turn area you click. Use the zoom controls to enlarge the page itself
- A wide window shows the cover on its own and the rest as two-page spreads (the **Aa** (display) panel in the toolbar switches to one page at a time)
- If pages are paired incorrectly, choose **Shift spreads by one page** in **Aa** or press <kbd>s</kbd> to pair pages starting with the cover. Toggle it again to restore the original pairing. The page you were on stays visible, and the app remembers the choice for each book on this device. The option also works with fixed-layout EPUBs that leave page sides unspecified
- A `ComicInfo.xml` gives the title (or "series number" when it has no title), the author and the language. Without one, the file name is the title
- There is no text, so searching and highlighting are not available. Bookmarks and notes are

### Aozora Bunko texts

A text file published by [Aozora Bunko](https://www.aozora.gr.jp/), Japan's public-domain library, opens as it is in Shift_JIS, UTF-8 or UTF-16 with a byte order mark. A translation shows the author and the translator side by side ("フョードル・ドストエフスキー, 神西清訳"), and, for any EPUB, its authors (`dc:creator`) are all shown in the order they are written, with the role of a translator, illustrator or editor when the book gives it. A short work without the notation legend or colophon, or an ordinary text, opens through the same text reader. A `.zip` holding one `.txt` opens without unpacking. If the text is in the Aozora Bunko format (the legend heading 【テキスト中に現れる記号について】 in the first 16 KiB, or a 底本： line in the first 16 KiB or last 8 KiB), it takes precedence over pictures. Otherwise, at least 10 pictures make the zip a comic. Several texts including an Aozora Bunko text are rejected because the remaining texts could be other works rather than notes (`__MACOSX` and hidden files do not count). When reading text in a zip, illustration notes also show JPEG, PNG, WebP and GIF pictures from the same zip. They fit the page in vertical and horizontal text, and clicking one enlarges it. Image names are relative to the text file’s folder. Unsafe names, absent pictures and non-image data show a caption or “［挿絵：name］” instead. A standalone `.txt` never reads neighbouring images, and gaiji images are not supported. Each text is capped at 32 MiB, whether opened directly as a `.txt` or extracted from a ZIP. Reading positions, bookmarks and the fingerprint belong to the zip file as one book. A single text outside the Aozora Bunko format can be opened in Reader, but its zip is not shelved by Hayate Library. The title and author are taken from the lines before the first blank line or rule (the first line is the title and the last line the author; when the last line is a translator, ending in 訳, the line before it is the author; a run of 9 or more lines is not a header and gives no author), the notation legend and the colophon are dropped, and this much of the notation is honoured:

| Written | Shown as |
| --- | --- |
| `漢字《かんじ》`, `｜any text《ruby》` | Ruby |
| `［＃「…」の右に「…」のルビ］` | Ordinary right-side ruby on the named text (above it in horizontal text) |
| `［＃「２０」は縦中横］`, `［＃縦中横］` … `［＃縦中横終わり］` | Tate-chu-yoko fits digits side by side in a vertical character cell. In horizontal text, they flow as usual |
| `［＃「…」は大見出し／中見出し／小見出し］` | A heading, which also goes in the table of contents |
| `［＃「…」に傍点］`, `［＃ここから傍点］` | Emphasis dots |
| `［＃「…」に傍線／太字／斜体］` | Underline, bold, italic |
| `［＃「…」に白ゴマ傍点］`, `［＃「…」の左に傍点］` | Emphasis marks in open sesame, filled or open circles or triangles, double circles, bullseyes or crosses. The left-side option draws below in horizontal text |
| `［＃「…」に二重傍線／鎖線／破線／波線］`, `［＃「…」の左に傍線］` | Double, dash-dot, dashed and wavy lines, with a left-side option |
| `［＃「2」は上付き小文字／下付き小文字］`, `［＃「ヶ」は小書き］` | Superscript, subscript and small kana |
| `［＃「…」は１段階大きな文字］`, `［＃「…」は２段階小さな文字］`, `［＃ここから２段階大きな文字］` … `［＃ここで大きな文字終わり］` | Larger or smaller characters, up to three steps and within the available line spacing |
| `［＃３字下げ］`, `［＃ここから３字下げ］`, `［＃地付き］` | Indent, flush to the end of the line |
| `［＃ここから改行天付き、折り返して３字下げ］`, `［＃ここから３字下げ、折り返して５字下げ］`, `［＃地から３字上げ］` | Separate indents for the first and wrapped lines, and space before the end of a line |
| `［＃横組み］` … `［＃横組み終わり］`, `［＃ここから横組み］` … `［＃ここで横組み終わり］` | Horizontal passages and paragraphs inside vertical text |
| `［＃「…」の左に「…」のルビ］` | Left-side ruby (to the left in vertical text, below in horizontal text). It is not added to characters that already have a right-side ruby; that ruby is kept |
| `［＃割り注］…［＃割り注終わり］` (`［＃改行］` inside splits the lines) | Warichu: half-size text stacked in two lines inside the line. It is one box, so it does not break across lines or columns, and a long one becomes three or more lines at the width of the line |
| `［＃ここから罫囲み］` … `［＃ここで罫囲み終わり］` | Ruled frame: lines at both ends of the lines and outside the first and last lines. The line grid does not move |
| `［＃罫囲み］` … `［＃罫囲み終わり］`, `［＃「…」は罫囲み］` | Inline ruled frame that encloses each wrapped portion |
| `［＃ここから２０字詰め］` … `［＃ここで字詰め終わり］` | Measure: lines are limited to that many characters (a frame inside it gets the same width) |
| `［＃「…」は同行大見出し／窓中見出し］` | Same-line heading (bold text that continues into the body on the same line) and window heading (placed in the corner at the start of the paragraph, with the body text wrapping around it). Both appear in the contents (a heading without large/medium/small is medium) |
| `［＃改ページ］`, `［＃改丁］` | A page break, which starts a new chapter |
| `［＃挿絵（fig01.png）入る］`, `［＃図（fig01.png）入る］` | An illustration from the zip (optional `、横321×縦456` dimensions are ignored; the picture fits the page) |
| `［＃「caption」のキャプション付きの図（fig02.png、横321×縦456）入る］` | An illustration from the zip and its caption |
| `［＃写真（fig03.jpg）入る］`, `［＃キャプション］` … `［＃キャプション終わり］` | A photo from the zip and caption text set a little smaller |
| `［＃レ］`, `［＃一レ］`, `［＃二］`, `［＃上］`, `［＃（ム）］` | Kanbun reading marks (kaeri) and okurigana: small, at the lower left and lower right of the character in vertical text, and below the character in horizontal text. They are not part of copied text, search or the reading position |
| `※［＃…、U+XXXX…］`, `※［＃「てへん＋劣」、第3水準1-84-77］` | That character (a JIS X 0213 plane-row-cell code is turned into its character too; a pair that is a base plus a combining mark is shown as the two code points). A description such as 魚＋完 is shown when the file gives no code or the table has none |

The gaiji (external character) mappings follow JIS X 0213; they are generated from Python's conversion table and cross-checked against glibc's iconv.

Anything else - a note about a page of the printed original, say - is left out. A work that marks no page breaks is cut into chapters at its headings, or every so many characters, since a chapter has to be laid out in full before its first page can be shown.

## Reading records and settings

Your reading position, bookmarks, notes and highlights are kept in a folder shared with the companion app [Hayate Library](https://github.com/hayatedayon/hayate-library), which reads them to mark part-read books on its shelves and to list a book's marks in its details. Only the reader writes the files of reading positions, bookmarks, notes and highlights.

| OS | Location |
| --- | --- |
| Linux | `$XDG_DATA_HOME/com.hayatedayon.hayate-shared/` (usually `~/.local/share/…`) |
| macOS | `~/Library/Application Support/com.hayatedayon.hayate-shared/` |
| Windows | `%LOCALAPPDATA%\com.hayatedayon.hayate-shared\` |

| File | What it holds |
| --- | --- |
| `reading-state.json` | For each book: the file location, its fingerprint, title, author (the first one, and the full list with translators and the like), the page you were on (and the character it started with) and when you last read it. For a book removed from "Recently read", when it was removed |
| `reading-log.json` | The days you finished books and the time you spent reading them. Per book fingerprint: the date and time of each finish, the reading time (seconds) and characters read per day (and the book's title and author). It holds **this computer's records only** and never the location of a book file. Hayate Library uses it for its statistics of time read and books finished |
| `annotations/` | One file per book (`<16 letters and digits>.json`) with its bookmarks, notes and highlights, when each last changed, and the ids of those removed and when (and the file location and fingerprint that tell which book they belong to). `index.json` in the same folder lists which file is which book's |
| `sync.json` | The folder synced through, and this computer's name in it (only once syncing is set up). Shared with Hayate Library; either app can change it |

The fingerprint is made from the file's size and the contents of its beginning and end, so that a book is recognised after its file moves. On Linux and macOS these files are created so that only you can read or write them. Deleting them affects nothing but what they record.

### Saving reading positions and marks

- Reading positions are saved after gathering up to half a second of page turns, and immediately when the window loses focus or becomes hidden. Closing the window normally, or using ⌘Q on macOS, waits for pending writes. OS shutdown, logout or forced termination can bypass that wait and lose the latest position. With a responsive screen and a working save location, the scheduled delay before writing is half a second.
- If saving fails, a notice explains why. If the records require a newer version, update Hayate Reader or Hayate Library. Check the folder’s permissions, free space and connection too. Unsaved bookmarks, notes and highlights stay on screen with a reminder that closing the book will lose them. Fix the folder and choose “Try again” to save your latest changes. A sync failure is reported separately from a successful save on this computer.
- If a file is damaged and cannot be read, it is not overwritten: it is kept beside the new one as `reading-state.<time>.broken.json` (for a file of marks, `<name>.<time>.broken.json`). If it merely cannot be read right now (permissions, a network home folder), nothing is written.
- `reading-state.json` keeps every book read, with no limit on their number. Only if the file would grow past the size it can be read back at (64 MiB, well over a hundred thousand books) are the books read longest ago dropped first. Nothing is ever dropped from the bookmarks, notes and highlights: a save that would take one book's file past its 64 MiB limit is not made, and the reader says so. Only the records kept for merging with other computers' - of bookmarks and highlights removed, and of books removed from "Recently read" - are bounded: the latest 5000 per book, and 10,000 books, are kept.
- Adding a bookmark or a highlight rewrites that book's file and nothing else, so saving stays as quick however many books have marks.

A book holds up to 1000 bookmarks and 2000 highlights. If you run out of room, the app tells you and keeps the marks you already made.

### Time spent reading and days finished

**The reading log (days finished, time read)** lives in its own file, `reading-log.json`, and nothing is ever dropped from it (unlike the reading-position file, it is not trimmed oldest-first when it grows; a synthetic record of five years, one to three books a day and 2000 books finished measured about 0.4 MiB, so three books a day for ten years should stay under 1 MiB). Time counts only while the window is in front and visible and you keep operating it (keys, clicks, the wheel, touch); when more than 10 minutes pass between two operations, that gap is not counted (you are taken to have stepped away; the same limit the "time left" estimate uses to ignore a page left on screen for more than 10 minutes). When the window goes behind or is hidden, time is counted up to that moment and stops. It is written about once a minute, and at once when you change books, close the window or the window goes behind; a forced quit loses what came after the last operation and up to about a minute not yet written. Reading time is recorded under the computer’s local date when the time is added. Those dates are kept when records from other computers are combined. The day you finished a book is counted once, when you reach the last page; flipping between the last page and the one before it adds nothing, and only going back into the first half of the book and reading to the end again counts as a new finish.

### Window and display settings

The window's size and place are kept in the app's own data folder (`com.hayatedayon.hayatereader/window-state.json`).
Settings are kept in the same data folder (they are not shared with Hayate Library). `settings.json` holds the display settings, the saved displays, your own themes, the display language and your reading pace; `book-settings.json` holds the vertical or horizontal text you chose for a book, a comic's page size (fit to the window, fit to the width, or scroll vertically) and its shifted spread (a book is recognised by its fingerprint, or by its location without one). A change is written at once (changes that keep coming are put together every 0.25 seconds), so a forced exit keeps what you changed just before (except for a few tens of milliseconds right after the change). There is no limit on the number of books: about 20,000 books take 1.3 MiB. Only when the file would pass its size limit (32 MiB, hundreds of thousands of books) is the change not written, and you are told so. A broken file is kept as `.broken.json` and a new one started; a file made by a newer version of the app is neither read nor rewritten.
The folder shared with Hayate Library also holds `reader-app.json`, which records the path used to launch Reader (release builds only: installers, portable builds and AppImages). Hayate Library reads it to open books in Hayate Reader directly.
The other way round, Hayate Library writes the volumes that follow each book it opens in the reader to `library-next.json`, so each of them leads on to the next. Only the library writes it; the reader reads it at the last page, and offers the next volume only when the file named is there and in a format the reader opens.

## Syncing between computers

In the settings panel, "Sync between computers" takes a folder that something else keeps the same on your computers - a file sync service, a share on a NAS - and shares your reading positions, bookmarks, notes and highlights through it. Reader itself makes no server connections.

A book is recognised by its file's contents (its fingerprint), not by where it is kept, so each computer can keep it in a different folder (a file with a different fingerprint, for example after a book manager rewrites its metadata, counts as another book). The sync setting is shared with Hayate Library, so changing it in either app changes it for both.

```
<your folder>/hayate-sync/devices/<computer's name>/reader/books/<name made from the fingerprint>.json   written by Hayate Reader
<your folder>/hayate-sync/devices/<computer's name>/reader/reading-log.json                              written by Hayate Reader (this computer's reading log)
<your folder>/hayate-sync/devices/<computer's name>/library/marks.json                                  written by Hayate Library
```

### How records from each computer are used

- Each computer writes only in its own folder and only reads the others'. That prevents conflicted copies and lost changes caused by multiple computers writing to the same file.
- Each computer’s `reader/books/` holds a file per book, with where it was read to (or, for a book removed from "Recently read", when it was removed) and its bookmarks, notes and highlights. Where the book's file is kept is never written.
- The reading log (`reading-log.json`) is put there as this computer's file, unchanged. The records of other computers are never taken in and rewritten, so the same time is never added twice. Hayate Library adds the computers up; when two computers finish the same book no more than 24 hours apart, it counts as the same read-through, once.
- Other computers' records are taken in when a book is opened, and after the start screen lists the books read recently (the list shows this computer's records at once, and is shown again if taking in the others changed it). The position is the one read last, wherever (if two were read at the same moment, the one further along); the bookmarks, notes and highlights are all kept, whichever computer made them, and where two computers changed the same one, the later change wins. A removed bookmark or highlight does not come back from another computer while the record of its removal is kept.
- A book removed from "Recently read" on another computer goes from the list here too (unless it was read here after that).
- Clocks drift apart. So that removing a bookmark made on another computer, or rewriting its note, is not treated as older than the original record, a change is always stamped after the record it changes.
- A bookmark made on another computer while a book is open here appears when the book is opened again.
- Stopping syncing keeps what was taken in so far, and what was written to the folder.
- Files written by other computers are treated like files edited by hand: bounded in size, never read through a symlink, and every value checked. A path found in them is never opened as a book.

## 🔒 Security and privacy

The app itself makes no network connections (no update checks, no telemetry).

An EPUB is an untrusted file that can contain arbitrary HTML, so book content is rendered in isolation (an Aozora Bunko text is converted to HTML and shown the same way).

- JavaScript in the book never runs (blocked by the CSP and the iframe `sandbox` attribute)
- Book content cannot reach the network, so remote images that would track your reading are not loaded. The CSP stops remote images, stylesheets, fonts, video and audio, and frames. It is applied twice: a chapter's document inherits the app page's CSP, and also carries its own CSP at the very top that allows only the book's pictures and fonts from its archive and the like (CSPs stack and the stricter one wins, so a book's own CSP cannot loosen it; development builds enforce the same policy). Connection hints the CSP does not cover (`<link rel="preconnect">` and the like, which look up a name and open a connection) are removed, tag and all, before a chapter is shown. The book's own pictures and embedded fonts are served by the app's `book-resource` protocol straight from the open book's archive, under an unguessable per-book key, and only pictures and fonts are served
- Links in the text are followed only when they point into the book. A link to somewhere outside it (`http:`, `https:`, `mailto:` and so on) opens neither a browser nor any other app; clicking it only shows the link's address on screen, as text. Mouse input never reaches the chapter's document (clicks, right-clicks and drags are taken by the layer over the page) and Tab never focuses it, so a link's default actions (navigation, a new window, a download, `ping`) do not happen. Release builds keep the WebView’s default menu in text fields such as notes and search, where it is useful for copying and pasting. Right-clicking elsewhere does not open the default menu.
- Your display settings, display language, reading pace and the vertical or horizontal text you chose for a book are stored in local files in the app’s data folder. On Linux and macOS, only you can read or write those files. The app does not send them elsewhere.
- Your reading position, bookmarks, notes and highlights, and your reading log (the days you finished books and the time and characters read), are stored in local files. On Linux and macOS, only you can read or write those files. The app does not send them elsewhere. Notes are exported only to a file you pick in a dialog
- Syncing between computers writes to the folder you picked, and only once you pick one. What it writes is each book's fingerprint, title and author with your records of it, never where the book is kept. Moving the folder between computers is up to the syncing service you chose; the app itself still makes no connections
- Each ZIP entry is capped at 64 MiB when extracted, so a zip bomb cannot exhaust memory

If you find a vulnerability, please report it privately as described in [SECURITY.md](../../SECURITY.md) rather than opening a public issue.

### Shutdown log

Release builds of Hayate Reader log the window close request, the outcome of waiting for the reading view to save (completion or timeout), the window closure, and the app exit.
Each event includes a timestamp and a process ID. The entries include no book titles, file paths, book text or reading records.

The log file is limited to 40,000 bytes. If the next entry would exceed the limit, Reader starts a new file and deletes the old one.

| OS | Log file |
| --- | --- |
| Windows | `%LOCALAPPDATA%\com.hayatedayon.hayatereader\logs\Hayate Reader.log` |
| macOS | `~/Library/Logs/com.hayatedayon.hayatereader/Hayate Reader.log` |
| Linux | `$XDG_DATA_HOME/com.hayatedayon.hayatereader/logs/Hayate Reader.log` |

On Linux, Reader uses `~/.local/share` if `$XDG_DATA_HOME` is unset or is not an absolute path.

Reader stores the shutdown log on your device and does not send it over the network.
If you report a problem closing the window, including the shutdown log entries for the time the problem occurred helps us see how far shutdown progressed.

## ♿ Accessibility

- **Contrast.** The interface (toolbar, panels, dialogs) and the text of the three built-in themes (light, dark, sepia) are measured against WCAG 2.2 AA (4.5:1 for text, 3:1 for input borders, icons and other components). A theme you create keeps the background, text and link colors you chose, and the editor warns you when the text or link color is close to the background. The interface's muted text, borders and error colors are pulled toward a readable strength to match the colors you chose.
- **High contrast.** With the OS's "increase contrast" setting (`prefers-contrast: more`), dividers, muted text and error text get stronger, and the focus ring gets thicker. The toolbar buttons are not hidden while you read, and links in the text are underlined. In fullscreen, the toolbar stays above the reading area.
- **Forced colors (Windows high contrast).** Button borders, the selected state, focus, panel edges and sliders are drawn with the system's colors (`Canvas`, `CanvasText`, `Highlight` and so on). Highlights in the text can still be told apart when the four colors turn into one, by their underline (solid, dashed, dotted or wavy).
- **Keyboard.** Press `?` for the keyboard shortcuts, including page turns and search. To select text for a highlight, drag across it with the mouse. While a dialog or panel is open, Tab cycles inside it, and Esc closes it and returns focus to the button you pressed to open the dialog or panel. Tabs and radios (themes, fonts and so on) move with the arrow keys. Focusing the position slider from the keyboard brings out the slider, which is otherwise hidden.
- **Screen readers.** Buttons, toggles (`aria-pressed`, `aria-expanded`), tabs, the slider (read out as "page N of M"), dialogs (`role="dialog"`), lists and the table of contents (the current chapter has `aria-current`) have roles, names and states. The frame holding the text is named after the chapter. When you stop turning pages, the chapter and page are announced once (silent while you keep turning).
- **Motion.** With the OS's "reduce motion" setting (`prefers-reduced-motion`), panels, buttons and other transitions stop, and so do the animations a book writes in its own CSS (turning a page has no animation; on Linux this was checked with GTK's "enable animations" turned off).
- **What was checked, and where.** On Linux (WebKitGTK 2.52.6): `prefers-contrast: more` (enabled with the GTK theme `HighContrast`), keyboard-only use (real X11 key input) and the AT-SPI accessibility tree (roles, names, states and `aria-live`). The automated tests (unit and end-to-end) pass.
- **What was not checked.** Windows high contrast (forced colors) and macOS were not tried on real machines (WebKitGTK cannot turn forced colors on, so the `@media (forced-colors: active)` rules were only seen in an approximation on Linux). Nothing was read aloud by NVDA, JAWS, VoiceOver or Orca (on Linux the check went as far as the accessibility tree). The reading order of vertical text for a screen reader was only seen as document (paragraph) order in the tree, not heard.

## Verifying release files and the SBOM

- Check a download against `SHA256SUMS.txt` to confirm it matches the release checksum. Run `gh attestation verify` to confirm GitHub Actions built it (see [SECURITY.md](../../SECURITY.md#検証済みのリリース--verifying-releases)).
- Each release also carries one SBOM (software bill of materials, CycloneDX 1.6 JSON) per platform, `hayate-reader-<version>-<platform>.cdx.json`. It lists the Rust crates in the executable, the npm packages in the user interface and the bundled fonts, with versions and licenses; development-only dependencies and dependencies of other operating systems are left out.
- To confirm that GitHub Actions attested the SBOM for an installer, run `gh attestation verify <installer> --repo hayatedayon/hayate-reader --predicate-type https://cyclonedx.org/bom` (see [SECURITY.md](../../SECURITY.md#検証済みのリリース--verifying-releases)).
