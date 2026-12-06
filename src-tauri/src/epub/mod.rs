//! EPUB の解析。アーカイブを開き、パッケージ文書を読み、章を 1 つずつ画面に渡す。
//!
//! 形式にはいくつかの層があり、変更がその層に留まるよう、層ごとにモジュールを分けてある。
//!
//! | モジュール    | 層                                                      |
//! | ------------- | ------------------------------------------------------- |
//! | [`archive`]   | OCF の ZIP コンテナ。項目の検索、大きさの上限、検証     |
//! | [`opf`]       | `container.xml` と OPF のパッケージ文書 (書誌・マニフェスト・スパイン) |
//! | [`toc`]       | 目次。ナビゲーション文書か NCX から                     |
//! | [`chapters`]  | 本文の文書。スタイルシートと画像を埋め込む              |
//! | [`resources`] | アーカイブの中のパスとメディアタイプ                    |
//! | [`xml`]       | 上のすべての解析が共有する quick-xml の小道具           |
//! | [`types`]     | 画面が見る serde の型 (`src/types/epub.ts` を参照)      |
//!
//! [`EpubParser`] はアーカイブを持ち、層が積み上げる状態 (パッケージのディレクトリ、
//! マニフェスト、ナビゲーションの href) を持つ。メソッドはそれぞれの層のモジュールにあり、
//! クレートのほかの部分が呼ぶ入口 ([`EpubParser::new`]・[`EpubParser::open`]・
//! [`EpubParser::load_chapter`]) だけがここにある。

pub(crate) mod archive;
mod chapters;
mod opf;
mod resources;
#[cfg(test)]
mod testing;
mod toc;
pub(crate) mod types;
mod xml;

pub use types::{ChapterContent, EpubBookInfo};

pub use resources::media_type;

/// このモジュールの外のテストのために、アプリと同じやり方で開いた見本の本と、開いたときの
/// パス。最初の値が落ちるまでファイルを残す。
#[cfg(test)]
pub(crate) fn testing_book() -> (Box<dyn std::any::Any>, String, crate::book::OpenBook) {
    let file = testing::sample_book();
    let path = file.path().to_string();
    let (_, book) = crate::book::OpenBook::open(&path).unwrap();
    (Box::new(file), path, book)
}

use std::collections::HashMap;
use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use zip::ZipArchive;

use types::{
    ConformanceLevel, ManifestItem, RenditionLayout, SpineItem, ValidationMessage,
    ValidationSeverity,
};

/// コマンドの間も開いておく EPUB。パッケージ文書を解析し直さずに章を読める。
/// 開いた本がとる形の 1 つ (`crate::book` を参照)。
pub struct OpenEpub {
    pub parser: EpubParser,
    pub spine: Vec<SpineItem>,
}

/// 開いた EPUB のアーカイブと、ここまでに分かったこと。
pub struct EpubParser {
    archive: ZipArchive<BufReader<File>>,
    /// パッケージ文書のあるディレクトリ。末尾にスラッシュを付ける (アーカイブの根にあれば空)。
    /// パッケージのすべての href はここからの相対。
    root_path: String,
    /// id ごとのマニフェストの項目。[`opf`] が埋める。
    manifest: HashMap<String, ManifestItem>,
    /// マニフェストが宣言していれば、EPUB のナビゲーション文書の href。
    nav_href: Option<String>,
    conformance: ConformanceLevel,
    validation_messages: Vec<ValidationMessage>,
    /// アプリがこの本の画像を返す場所 (`book-resource` プロトコル。crate::resources を参照)。
    /// スラッシュで終わる。あれば、章の画像はバイトを `data:` URI で運ばずにここを指す。
    /// 無ければ (テスト) 埋め込む。
    resource_base: Option<String>,
    /// 章が持つ形のスタイルシート (`url()` を書き換えたもの)。アーカイブのパスごと。
    /// ほとんどの本は同じ 1〜2 個をすべての章からリンクし、そのままでは章ごとに展開し直して
    /// 書き換え直すことになる。
    stylesheets: HashMap<String, String>,
    /// `stylesheets` が持つ文字の大きさの合計 (本ごとの上限の判定用)。
    stylesheet_bytes: u64,
    /// 上限を超えて断ったスタイルシートのアーカイブのパス。断ったものを何度も展開しない。
    refused_stylesheets: std::collections::HashSet<String>,
    /// いま組み立てている章に、あと何バイトのスタイルシートを入れられるか。
    chapter_style_budget: u64,
    /// いま `data:` URI にできる、base64 にした後のバイト数の残り (章ごと・スタイルシートごと)。
    inline_budget: u64,
}

impl EpubParser {
    pub fn new(path: &str) -> Result<Self, String> {
        Self::with_conformance(path, ConformanceLevel::Lenient)
    }

    pub fn with_conformance(path: &str, conformance: ConformanceLevel) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("Failed to open file: {}", e))?;
        let reader = BufReader::new(file);
        let archive =
            ZipArchive::new(reader).map_err(|e| format!("Failed to read ZIP archive: {}", e))?;

        let mut parser = Self {
            archive,
            root_path: String::new(),
            manifest: HashMap::new(),
            nav_href: None,
            conformance,
            validation_messages: Vec::new(),
            resource_base: None,
            stylesheets: HashMap::new(),
            stylesheet_bytes: 0,
            refused_stylesheets: std::collections::HashSet::new(),
            chapter_style_budget: chapters::MAX_CHAPTER_STYLE_BYTES,
            inline_budget: chapters::MAX_CHAPTER_INLINE_BYTES,
        };

        // EPUB RS: OCF コンテナを確かめる
        parser.validate_ocf_container(Path::new(path))?;

        Ok(parser)
    }

    fn add_validation_message(&mut self, severity: ValidationSeverity, code: &str, message: &str) {
        self.validation_messages.push(ValidationMessage {
            severity,
            code: code.to_string(),
            message: message.to_string(),
        });
    }

    /// EPUB を開き、章の中身は読み込まずに本の情報を返す (速い)
    pub fn open(&mut self) -> Result<(EpubBookInfo, Vec<SpineItem>), String> {
        let container_xml = self.read_file("META-INF/container.xml")?;
        let rootfile_path = self.parse_container(&container_xml)?;
        self.root_path = Path::new(&rootfile_path)
            .parent()
            .map(|p| {
                let s = p.to_string_lossy().to_string();
                if s.is_empty() {
                    s
                } else {
                    format!("{}/", s)
                }
            })
            .unwrap_or_default();

        let opf_content = self.read_file(&rootfile_path)?;
        let (mut metadata, manifest, spine) = self.parse_opf(&opf_content)?;
        self.manifest = manifest;

        // 固定レイアウトのパッケージは rendition:viewport を省き、ページの大きさを本文の
        // 文書ごとの <meta name="viewport"> でだけ宣言することが多い。本全体の
        // ビューポートにも意味があるよう、最初の本文のページで代わりにする (表紙は大きさが
        // 違うことがあるので飛ばす)。
        if metadata.layout == RenditionLayout::PrePaginated
            && (metadata.viewport_width.is_none() || metadata.viewport_height.is_none())
        {
            let candidate = spine
                .iter()
                .find(|item| {
                    item.properties.iter().any(|p| {
                        p.ends_with("page-spread-left") || p.ends_with("page-spread-right")
                    })
                })
                .or_else(|| spine.first());
            if let Some(item) = candidate {
                let page_path = format!("{}{}", self.root_path, item.href);
                if let Ok(content) = self.read_file(&page_path) {
                    if let Some((w, h)) = Self::extract_viewport_from_content(&content) {
                        metadata.viewport_width = Some(w);
                        metadata.viewport_height = Some(h);
                    }
                }
            }
        }

        // 必須の書誌を確かめる (EPUB 3.3)
        self.validate_metadata(&metadata);

        let toc = self.parse_toc()?;
        let total_chapters = spine.len();

        Ok((
            EpubBookInfo {
                metadata,
                toc,
                spine: spine.clone(),
                total_chapters,
                validation_messages: self.validation_messages.clone(),
                fingerprint: String::new(),
                open_id: 0,
            },
            spine,
        ))
    }

    /// 章を 1 つ、番号で読み込む (必要になったときに読むため)
    pub fn load_chapter(
        &mut self,
        spine: &[SpineItem],
        index: usize,
    ) -> Result<ChapterContent, String> {
        if index >= spine.len() {
            return Err(format!("Chapter index {} out of range", index));
        }

        let item = &spine[index];
        let chapters = self.load_chapters(std::slice::from_ref(item))?;
        chapters
            .into_iter()
            .next()
            .ok_or_else(|| "Failed to load chapter".to_string())
    }
}
