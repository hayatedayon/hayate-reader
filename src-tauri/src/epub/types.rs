//! 画面が見る型。`src/types/epub.ts` が同じ形を持つので、ここにフィールドを足したら、
//! 向こうにも足す。

use serde::{Deserialize, Serialize};

/// EPUB Reading System の準拠の度合い
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ConformanceLevel {
    /// 厳密: 検証のエラーをすべて報告する
    Strict,
    /// 緩い: 準拠していない EPUB も処理してみる
    Lenient,
}

/// 検証の警告・エラー
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidationMessage {
    pub severity: ValidationSeverity,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ValidationSeverity {
    Error,
    Warning,
    Info,
}

/// EPUB 3.3 の仕様が定める中心的なメディアタイプ
/// https://www.w3.org/TR/epub-33/#sec-core-media-types
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreMediaType {
    // 画像の型
    Gif,
    Jpeg,
    Png,
    Svg,
    Webp,
    // 本文の文書の型
    XhtmlContentDocument,
    // スタイルの型
    Css,
    // フォントの型
    Woff,
    Woff2,
    OpenType,
    TrueType,
    // 音声の型
    Mp3,
    Mp4Audio,
    // スクリプトの型
    JavaScript,
    // そのほか
    Ncx, // 古いナビゲーション (EPUB 2 との互換)
    Smil,
    Pls,
    Unknown(String),
}

impl CoreMediaType {
    pub fn from_media_type(media_type: &str) -> Self {
        match media_type {
            "image/gif" => Self::Gif,
            "image/jpeg" => Self::Jpeg,
            "image/png" => Self::Png,
            "image/svg+xml" => Self::Svg,
            "image/webp" => Self::Webp,
            "application/xhtml+xml" => Self::XhtmlContentDocument,
            "text/css" => Self::Css,
            "font/woff" | "application/font-woff" => Self::Woff,
            "font/woff2" => Self::Woff2,
            "font/otf" | "application/vnd.ms-opentype" => Self::OpenType,
            "font/ttf" | "application/font-sfnt" => Self::TrueType,
            "audio/mpeg" => Self::Mp3,
            "audio/mp4" => Self::Mp4Audio,
            "text/javascript" | "application/javascript" => Self::JavaScript,
            "application/x-dtbncx+xml" => Self::Ncx,
            "application/smil+xml" => Self::Smil,
            "application/pls+xml" => Self::Pls,
            other => Self::Unknown(other.to_string()),
        }
    }

    pub fn is_core_media_type(&self) -> bool {
        !matches!(self, Self::Unknown(_))
    }
}

/// EPUB 3.3 の rendition のレイアウトの型
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum RenditionLayout {
    #[default]
    Reflowable, // 既定: 本文を流し込む
    PrePaginated, // 固定レイアウト (漫画・コミックなど)
}

/// EPUB 3.3 の rendition の見開きの型
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum RenditionSpread {
    #[default]
    Auto, // 既定: 端末に合わせて Reading System が決める
    None,      // 見開きにしない
    Landscape, // 横向きのときだけ見開き
    Portrait,  // 縦向きのときだけ見開き (まれ)
    Both,      // いつも見開き
}

/// EPUB 3.3 の rendition の流れの型
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum RenditionFlow {
    #[default]
    Auto, // 既定: リフローならページ分け
    Paginated,   // 1 ページずつの移動
    Scrolled,    // スパインの項目の中を続けてスクロール
    ScrolledDoc, // 文書全体を続けてスクロール
}

/// 著者・訳者など、本に名前の挙がる人 1 人 (`dc:creator` 1 つ分)。表示のための一覧の要素で、
/// 識別子や記録には使わない (それは [`EpubMetadata::author`] の 1 人)。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Creator {
    pub name: String,
    /// MARC の役割コード (`aut`・`trl`・`ill`・`edt` …)。小文字にそろえる。書いていなければ空
    pub role: String,
}

/// 表示用の著者の一覧に入れる人数と、1 人の名前の長さ (文字数) の上限。悪意のある本や
/// 共有ファイルが一覧を膨らませないため
pub(crate) const MAX_CREATORS: usize = 100;
pub(crate) const MAX_CREATOR_CHARS: usize = 200;

/// 役割コードをそろえる (前後の空白を除いて小文字に)。`marc:relators` の `trl` などの短い
/// コードだけを残し、長い文や記号を含むものは役割として読まない。Hayate Library の
/// `creators.rs` と同じ (見本 `shared-format/vectors/creators.json`)
pub(crate) fn normalize_role(raw: &str) -> String {
    let role = raw.trim().to_ascii_lowercase();
    if role.len() <= 8 && role.chars().all(|c| c.is_ascii_lowercase()) {
        role
    } else {
        String::new()
    }
}

/// 共有ファイルに持つ著者の人数。本 1 冊の記録を小さく保つため、EPUB を開いたとき
/// (`MAX_CREATORS`) より少ない。これを超える人は、最近読んだ本などの表示では出ない
pub(crate) const MAX_SHARED_CREATORS: usize = 20;

/// 共有ファイルの `authors` (ほかのアプリや端末が書いたもの) を、使える形にする。名前の無い人は
/// 落とし、名前の長さ・人数に上限を付け、役割は短いコードだけにする
pub(crate) fn clean_creators(creators: Vec<Creator>) -> Vec<Creator> {
    creators
        .into_iter()
        .filter_map(|creator| {
            let name = crate::shared_file::clamp_text(creator.name, MAX_CREATOR_CHARS);
            let name = name.trim();
            (!name.is_empty()).then(|| Creator {
                name: name.to_string(),
                role: normalize_role(&creator.role),
            })
        })
        .take(MAX_SHARED_CREATORS)
        .collect()
}

/// パッケージ文書が本について言うことすべて。`Default` は OPF の解析が
/// 埋めていく出発点なので、新しいフィールドを足しても向こうを変える必要はない。ここで
/// 分かりやすい空の値を与え、解析するところで読む。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EpubMetadata {
    pub title: String,
    /// 最初の著者 1 人。本の識別子 (青空文庫の `aozora:<題名>:<著者>`)・読書の記録・しおりの記録が
    /// 使うので、意味を変えない (表示は下の `authors`)
    pub author: String,
    /// 表示用の著者・訳者などの一覧 (`dc:creator` を書かれた順に。青空文庫は原著者と翻訳者)。
    /// 空なら、画面は `author` を使う
    pub authors: Vec<Creator>,
    pub language: String,
    pub publisher: String,
    pub description: String,
    pub direction: String,    // ltr・rtl・空 (page-progression-direction)
    pub writing_mode: String, // vertical-rl・horizontal-tb・空
    // EPUB 3.3 で必須のフィールド
    pub identifier: String, // dc:identifier (unique-identifier)
    pub modified: String,   // dcterms:modified
    // EPUB 3.3 の rendition のプロパティ
    pub layout: RenditionLayout,      // rendition:layout
    pub spread: RenditionSpread,      // rendition:spread
    pub flow: RenditionFlow,          // rendition:flow
    pub viewport_width: Option<u32>,  // 固定レイアウト用: ビューポートの幅
    pub viewport_height: Option<u32>, // 固定レイアウト用: ビューポートの高さ
    // そのほかの書誌
    pub cover_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TocItem {
    pub id: String,
    pub label: String,
    pub href: String,
    pub children: Vec<TocItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpineItem {
    pub id: String,
    pub href: String,
    pub linear: bool,            // EPUB RS: linear 属性 (既定は true)
    pub properties: Vec<String>, // EPUB RS: itemref の properties
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestItem {
    pub id: String,
    pub href: String,
    pub media_type: String,
    pub properties: Vec<String>,
    pub fallback: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterContent {
    pub id: String,
    pub href: String,
    pub content: String,
}

// 最初の読み込みのための軽い本の情報
#[derive(Debug, Serialize, Deserialize)]
pub struct EpubBookInfo {
    pub metadata: EpubMetadata,
    pub toc: Vec<TocItem>,
    pub spine: Vec<SpineItem>,
    pub total_chapters: usize,
    pub validation_messages: Vec<ValidationMessage>,
    /// ファイルの指紋 (crate::fingerprint)。本を開くコマンドが埋める。ファイルが
    /// 移動した後に、本の記録を見つけ直すためのもの
    #[serde(default)]
    pub fingerprint: String,
    /// 本を開いた回ごとの識別番号。遅れて届いた古い close_book が開き直した同じ本を
    /// 閉じてしまわないようにする
    #[serde(default)]
    pub open_id: u64,
}
