//! 画面が受け取る形のエラー。
//!
//! Rust 側は利用者に見せる文言を持たない。コマンドは、画面が自分の文言
//! (`src/i18n/messages/` の `errors` の下) から引くコードで失敗し、不具合の報告に
//! 役立つときは、その裏の技術的な詳細も付ける。コードを足したら、すべての言語の
//! `errors` にも足す (足りなければ、型チェックと `src/i18n/core.test.ts` が見つける)。

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct UserError {
    /// 画面の文言の `errors` の鍵
    pub code: &'static str,
    /// 裏で何が起きたか。英語で、不具合の報告のため。翻訳した文言の下に小さく出し、
    /// 代わりには出さない
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl UserError {
    pub const fn new(code: &'static str) -> Self {
        Self { code, detail: None }
    }

    pub fn with_detail(code: &'static str, detail: impl std::fmt::Display) -> Self {
        Self {
            code,
            detail: Some(detail.to_string()),
        }
    }

    /// 保存に失敗した理由を、文言を解析せずに画面へ伝える。
    pub fn saving(err: std::io::Error, fallback: &'static str, unwritable: &'static str) -> Self {
        use std::io::ErrorKind;
        let code = if crate::shared_file::is_newer_error(&err) {
            "recordsNewerVersion"
        } else if matches!(
            err.kind(),
            ErrorKind::PermissionDenied
                | ErrorKind::StorageFull
                | ErrorKind::ReadOnlyFilesystem
                | ErrorKind::NotFound
                | ErrorKind::NotADirectory
                | ErrorKind::IsADirectory
                | ErrorKind::WriteZero
                | ErrorKind::QuotaExceeded
                | ErrorKind::NotConnected
                | ErrorKind::ConnectionAborted
                | ErrorKind::ConnectionReset
                | ErrorKind::TimedOut
        ) {
            unwritable
        } else {
            fallback
        };
        Self::with_detail(code, err)
    }

    /// 起きるはずのないこと (毒されたロック)。詳細はログに回し、画面は失敗したことだけを
    /// 知る。
    pub fn internal(detail: impl std::fmt::Display) -> Self {
        log::error!("{detail}");
        Self::new("internal")
    }
}

impl std::fmt::Display for UserError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.detail {
            Some(detail) => write!(f, "{} ({detail})", self.code),
            None => f.write_str(self.code),
        }
    }
}

pub type CommandResult<T> = Result<T, UserError>;

#[cfg(test)]
mod tests {
    use super::UserError;

    #[test]
    fn save_errors_keep_the_reason_separate_from_the_english_detail() {
        use std::io::{Error, ErrorKind};
        let saving = |err| UserError::saving(err, "stateNotSaved", "stateNotWritable");
        let newer = crate::shared_file::newer_error(std::path::Path::new("state.json"), 99, 1);
        assert_eq!(saving(newer).code, "recordsNewerVersion");
        for kind in [
            ErrorKind::PermissionDenied,
            ErrorKind::StorageFull,
            ErrorKind::NotFound,
            ErrorKind::ReadOnlyFilesystem,
            ErrorKind::NotConnected,
        ] {
            let error = saving(Error::from(kind));
            assert_eq!(error.code, "stateNotWritable");
            assert!(error.detail.is_some());
        }
        assert_eq!(saving(Error::other("unexpected")).code, "stateNotSaved");
        assert_eq!(
            saving(Error::from(ErrorKind::Unsupported)).code,
            "stateNotSaved"
        );
    }

    #[test]
    fn serializes_the_code_and_the_detail_when_there_is_one() {
        assert_eq!(
            serde_json::to_value(UserError::new("bookNotOpen")).unwrap(),
            serde_json::json!({ "code": "bookNotOpen" })
        );
        assert_eq!(
            serde_json::to_value(UserError::with_detail("invalidBook", "no rootfile")).unwrap(),
            serde_json::json!({ "code": "invalidBook", "detail": "no rootfile" })
        );
    }
}
