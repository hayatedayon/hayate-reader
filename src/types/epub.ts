// EPUB Reading System 3.3 に準拠した型

// EPUB 3.3 の rendition のレイアウトの型
export type RenditionLayout = "Reflowable" | "PrePaginated";

// EPUB 3.3 の rendition の見開きの型
export type RenditionSpread = "Auto" | "None" | "Landscape" | "Portrait" | "Both";

// EPUB 3.3 の rendition の流れの型
export type RenditionFlow = "Auto" | "Paginated" | "Scrolled" | "ScrolledDoc";

/** 著者・訳者など、本に名前の挙がる人 1 人 (`dc:creator` 1 つ分。表示用) */
export interface Creator {
  name: string;
  /** MARC の役割コード (`aut`・`trl`・`ill`・`edt` …)。小文字。書いていなければ空 */
  role: string;
}

export interface EpubMetadata {
  title: string;
  /** 最初の著者 1 人。識別子と記録に使う (表示は `authors`) */
  author: string;
  /** 表示用の著者・訳者などの一覧 (書かれた順。青空文庫の翻訳作品は原著者と翻訳者) */
  authors: Creator[];
  language: string;
  publisher: string;
  description: string;
  direction: string;      // ltr・rtl・空 (page-progression-direction)
  writing_mode: string;   // vertical-rl・horizontal-tb・horizontal-rl・空
  // EPUB 3.3 で必須のフィールド
  identifier: string;     // dc:identifier (unique-identifier)
  modified: string;       // dcterms:modified
  // EPUB 3.3 の rendition のプロパティ
  layout: RenditionLayout;           // rendition:layout
  spread: RenditionSpread;           // rendition:spread
  flow: RenditionFlow;               // rendition:flow
  viewport_width: number | null;     // 固定レイアウト用: ビューポートの幅
  viewport_height: number | null;    // 固定レイアウト用: ビューポートの高さ
  // そのほかの書誌
  cover_id: string | null;
}

export interface TocItem {
  id: string;
  label: string;
  href: string;
  children: TocItem[];
}

export interface SpineItem {
  id: string;
  href: string;
  linear: boolean;           // EPUB RS: linear 属性 (既定は true)
  properties: string[];      // EPUB RS: itemref の properties
}

export interface ChapterContent {
  id: string;
  href: string;
  content: string;
}

export interface EpubData {
  metadata: EpubMetadata;
  toc: TocItem[];
  spine: SpineItem[];
  chapters: ChapterContent[];
}

// EPUB RS への準拠の確かめから出る、検証の知らせ
export type ValidationSeverity = "Error" | "Warning" | "Info";

export interface ValidationMessage {
  severity: ValidationSeverity;
  code: string;
  message: string;
}

// 最初の読み込みを速くするための軽い本の情報
export interface EpubBookInfo {
  metadata: EpubMetadata;
  toc: TocItem[];
  spine: SpineItem[];
  total_chapters: number;
  validation_messages: ValidationMessage[];
  /** ファイルの指紋。移動した後に記録を見つけ直すためのもの */
  fingerprint: string;
  /** 本を開いた回ごとの識別番号 (古い close_book が開き直した同じ本を閉じないようにする) */
  open_id?: number;
}
