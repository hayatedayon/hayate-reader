//! この端末にインストールされたフォントファミリー。フォントの選択のため。
//!
//! webview にシステムが持つものを聞くことはできない (Local Font Access API は WebKitGTK に
//! 無い) ので、フォントファイルそのものから一覧を読み、画面に 1 回だけ送る。読むには
//! 時間がかかるので、最初に聞かれたときだけ行い、2 回は行わない。
//!
//! ここの名前はどれも本のページの CSS の中に入るので、書き込む宣言を閉じてしまいうる名前は、
//! エスケープせずに落とす。名前に引用符を含むフォントを探している人はいない。画面も
//! 同じことをもう一度確かめる。選んだ名前は、画面が保存した設定からも読み戻すため。

use std::collections::BTreeSet;
use std::sync::OnceLock;

/// 実在するどのファミリー名よりも長い
const MAX_NAME_LENGTH: usize = 100;

/// これより多い書体を持つ端末は、フォントのフォルダにフォント以外のものを持っている。一覧は
/// メニューのためで、目録ではない。
const MAX_FAMILIES: usize = 2000;

static FAMILIES: OnceLock<Vec<String>> = OnceLock::new();

/// 使えるすべてのファミリー名。アルファベット順。
pub fn families() -> &'static [String] {
    FAMILIES.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();

        let mut names: BTreeSet<String> = BTreeSet::new();
        for face in db.faces() {
            if let Some(name) = family_name(face) {
                names.insert(name);
            }
            if names.len() >= MAX_FAMILIES {
                break;
            }
        }
        names.into_iter().collect()
    })
}

/// 書体に付けて出す名前。フォントは言語ごとに名前を持つ。CSS がどの OS でも合わせるのは
/// 英語の名前なので、1 つの OS しか知らない土地の名前より優先する。
fn family_name(face: &fontdb::FaceInfo) -> Option<String> {
    let name = face
        .families
        .iter()
        .find(|(_, language)| *language == fontdb::Language::English_UnitedStates)
        .or_else(|| face.families.first())
        .map(|(name, _)| name.trim())?;
    is_usable(name).then(|| name.to_string())
}

fn is_usable(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_LENGTH
        && !name.chars().any(|ch| {
            ch.is_control() || matches!(ch, '"' | '\'' | '\\' | ';' | '{' | '}' | '<' | '>')
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_that_could_break_out_of_a_css_declaration_is_dropped() {
        assert!(is_usable("Noto Serif CJK JP"));
        assert!(is_usable("BIZ UDPMincho"));
        assert!(!is_usable(""));
        assert!(!is_usable("Evil\"; color: red"));
        assert!(!is_usable("New\nLine"));
        assert!(!is_usable(&"x".repeat(MAX_NAME_LENGTH + 1)));
    }

    #[test]
    fn the_list_is_sorted_and_free_of_duplicates() {
        let families = families();
        assert!(families.windows(2).all(|pair| pair[0] < pair[1]));
    }
}
