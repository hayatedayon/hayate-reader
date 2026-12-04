//! 青空文庫の注記が指す画像。ZIP の中だけを調べ、外のファイルは読まない。

use std::collections::HashMap;
use std::fs::File;
use std::io::BufReader;

use zip::ZipArchive;

use crate::epub::archive::read_entry_capped;
use crate::resources::{raster_image_mime, safe_image_name};

pub(super) struct ZipImages {
    archive: ZipArchive<BufReader<File>>,
    directory: String,
    /// 同じ注記で何度も展開しない。無い項目と画像でない項目も覚える。
    checked: HashMap<String, Option<String>>,
}

impl ZipImages {
    pub fn new(archive: ZipArchive<BufReader<File>>, text_name: &str) -> Self {
        let directory = if safe_image_name(text_name) {
            text_name.rsplit_once('/').map_or("", |(dir, _)| dir)
        } else {
            ""
        };
        Self {
            archive,
            directory: directory.into(),
            checked: HashMap::new(),
        }
    }

    /// 名前は文字列として ZIP の索引を引くだけ。`Path::join` や展開・書き出しはしない。
    pub fn check(&mut self, name: &str) -> Option<String> {
        if let Some(checked) = self.checked.get(name) {
            return checked.clone();
        }
        let checked = self.check_entry(name);
        self.checked.insert(name.into(), checked.clone());
        checked
    }

    fn check_entry(&mut self, name: &str) -> Option<String> {
        if !safe_image_name(name) {
            return None;
        }
        let entry_name = if self.directory.is_empty() {
            name.to_string()
        } else {
            format!("{}/{name}", self.directory)
        };
        let mut entry = self.archive.by_name(&entry_name).ok()?;
        if entry.is_dir() {
            return None;
        }
        let bytes = read_entry_capped(&mut entry, &entry_name).ok()?;
        raster_image_mime(&bytes)?;
        Some(entry_name)
    }

    pub fn into_names(self) -> HashMap<String, String> {
        self.checked
            .into_iter()
            .filter_map(|(name, entry)| entry.map(|entry| (name, entry)))
            .collect()
    }
}
