// Hayate Library に、このアプリの場所を伝える。
//
// Library は .epub に関連付けられたアプリで本を開き、それはこのアプリとは限らない。
// そうなると、Library が出す読書位置はいつまでも動かない。Library がリーダーを
// 直接起動できるよう、リーダーは起動のたびに、2 つのアプリが共有するフォルダに自分の場所を
// 残す (`reader-app.json`)。インストーラが置く場所に無い写し (AppImage や Portable 版) を
// Library が見つけるには、これしか方法が無い。
//
// 読書位置と同じく、書くのはリーダーで、Library は読むだけ。Library は、何かを起動する前に
// 見つけたもの (このアプリの名前を持つ実行ファイルの絶対パス) を確かめる。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::shared_file::{ensure_private_dir, write_private_file_atomically};

const FILE_NAME: &str = "reader-app.json";
const FORMAT_VERSION: u32 = 1;

#[derive(Debug, Deserialize, PartialEq, Serialize)]
struct Registration {
    version: u32,
    executable: String,
}

/// このアプリを起動できる場所を記録する。何も変わっていなければ飛ばし、ふだんの起動では何も
/// 書かない。
pub fn register(shared_dir: &Path) -> std::io::Result<()> {
    let Some(executable) = own_location() else {
        return Ok(());
    };
    write_registration(shared_dir, &executable)
}

fn write_registration(shared_dir: &Path, executable: &Path) -> std::io::Result<()> {
    let registration = Registration {
        version: FORMAT_VERSION,
        executable: executable.to_string_lossy().into_owned(),
    };
    let file = shared_dir.join(FILE_NAME);
    let current = fs::read(&file)
        .ok()
        .and_then(|data| serde_json::from_slice::<Registration>(&data).ok());
    if current.as_ref() == Some(&registration) {
        return Ok(());
    }
    let data = serde_json::to_vec_pretty(&registration).map_err(std::io::Error::other)?;
    ensure_private_dir(shared_dir)?;
    write_private_file_atomically(&file, &data)
}

/// このアプリをもう一度起動するためのもの。
///
/// AppImage は、終わると消えるマウントから動くので、もう一度起動できるのは中の
/// バイナリではなくイメージ (`$APPIMAGE`)。macOS では .app のバンドルで、`open -a` が OS の
/// 想定どおりに起動する。
fn own_location() -> Option<PathBuf> {
    if let Some(image) = std::env::var_os("APPIMAGE").filter(|image| !image.is_empty()) {
        return Some(PathBuf::from(image));
    }
    let exe = std::env::current_exe().ok()?;
    if cfg!(target_os = "macos") {
        if let Some(bundle) = exe
            .ancestors()
            .find(|dir| dir.extension().is_some_and(|ext| ext == "app"))
        {
            return Some(bundle.to_path_buf());
        }
    }
    Some(exe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_location_and_leaves_an_unchanged_one_alone() {
        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        let exe = Path::new("/opt/hayate-reader/hayate-reader");

        write_registration(&shared, exe).unwrap();
        let file = shared.join(FILE_NAME);
        let written: Registration = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(written.executable, "/opt/hayate-reader/hayate-reader");
        assert_eq!(written.version, FORMAT_VERSION);

        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_registration(&shared, exe).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), modified);

        write_registration(&shared, Path::new("/usr/bin/hayate-reader")).unwrap();
        let moved: Registration = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(moved.executable, "/usr/bin/hayate-reader");
    }
}

/// Hayate Library と共有する形 (shared-format/)
#[cfg(test)]
mod shared_format_tests {
    use super::*;

    #[test]
    fn writes_the_shared_registration() {
        crate::shared_format::assert_writes::<Registration>("reader-app.json");
    }
}

/// 計算の見本 (shared-format/vectors/) に従う。Hayate Library の reader_app.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{string, vectors};

    #[test]
    fn names_are_the_shared_ones() {
        let c = vectors("constants");
        assert_eq!(FILE_NAME, string(&c["files"]["readerApp"], "readerApp"));
    }
}
