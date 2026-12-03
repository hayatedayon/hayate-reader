// 最初の画面に並べる、最近読んだ本。
//
// 表紙は出さない。表紙を得るには EPUB を開く必要があり、描く前に何冊もの本を
// 展開しなければならない最初の画面は、遅い最初の画面になる。代わりに出すのは、
// 共有ファイルがすでに知っていること。題名、書いた人、どこまで読んだか、それがいつか。

import type { RecentBook } from "../api";
import { useI18n } from "../i18n/useI18n";
import { authorsText } from "../reader/authors";

interface RecentBooksProps {
  books: RecentBook[];
  onOpen: (path: string) => void;
  onForget: (path: string) => void;
}

export function RecentBooks({ books, onOpen, onForget }: RecentBooksProps) {
  const { m, language } = useI18n();
  const dates = new Intl.DateTimeFormat(language, { dateStyle: "medium" });
  if (books.length === 0) return null;

  return (
    <section className="recent-books" aria-label={m.recent.title}>
      <h2 className="recent-title">{m.recent.title}</h2>
      <ul className="recent-list">
        {books.map((book) => {
          const lastRead = Date.parse(book.lastReadAt);
          const percent = Math.round(book.progress * 100);
          const author = authorsText(book.authors, book.author, m.book);
          return (
            <li className={`recent-item ${book.missing ? "missing" : ""}`} key={book.path}>
              <button
                className="recent-link"
                onClick={() => onOpen(book.path)}
                disabled={book.missing}
                title={book.missing ? m.recent.missing : book.path}
              >
                <span className="recent-book-title">{book.title || book.path}</span>
                <span className="recent-meta">
                  {author && <span className="recent-author" title={author}>{author}</span>}
                  <span className="recent-progress">
                    {book.missing
                      ? m.recent.missing
                      : book.finished
                        ? m.recent.finished
                        : m.recent.progress(percent)}
                  </span>
                  {Number.isFinite(lastRead) && (
                    <span className="recent-date">{dates.format(lastRead)}</span>
                  )}
                </span>
                {/* 読み終えた本・見つからない本も、同じ高さの場所を空けておく (行の高さをそろえる) */}
                <span className={`recent-bar${book.missing || book.finished ? " placeholder" : ""}`} aria-hidden="true">
                  {!book.missing && !book.finished && (
                    <span className="recent-bar-fill" style={{ width: `${percent}%` }} />
                  )}
                </span>
              </button>
              <button
                className="recent-forget"
                onClick={() => onForget(book.path)}
                aria-label={m.recent.forget}
                title={m.recent.forget}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
