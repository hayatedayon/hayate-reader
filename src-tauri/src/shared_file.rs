// リーダーが持つ小さな JSON ファイルの読み書き。
//
// ほとんどは Hayate Library と共有するフォルダにあり (読書位置・印・アプリのインストール先)、
// 1 つはアプリ自身のフォルダにある (ウィンドウの大きさ)。どれも同じように扱い、そのための
// モジュール。
//
//   - 読むときはシンボリックリンクを辿らず、こちらのものにしては大きすぎるものは読まない。
//     無いファイルは空として読む
//   - 書き直すファイルは先に読む。今読めないもの (権限、ネットワークのホームフォルダが
//     切れた) はそのままにして書き込みを失敗させる。上書きすると中身がすべて失われるため。
//     解析できないものは、新しく書く前に `annotations.1767225600.broken.json` のように脇へ
//     移す。新しいビルドが書いたものかもしれず、人がまだ直せるものかもしれない
//   - 版 (`version`) のあるファイルは、自分の知る版より新しければ、中身を解釈せず (無いものと
//     同じに読み)、書き直しは失敗させる。新しいビルドが書いたものなので、知らない欄を落として
//     書き戻したり、壊れたものとして脇へ移したりしない (`ReadError::Newer`)
//   - 書くときは一時ファイルに書いてから置き換えるので、もう片方のアプリが書きかけの
//     ファイルを読むことはない。フォルダとファイルは利用者だけのもの

use std::fs;
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::de::{
    DeserializeOwned, DeserializeSeed, Deserializer, IntoDeserializer, MapAccess, Visitor,
};
use serde::Serialize;

/// ファイルを使えなかった理由
#[derive(Debug)]
pub enum ReadError {
    /// あるが、今は読めなかった。上書きすると失われる
    Io(std::io::Error),
    /// 読めたが、こちらが使うものではない。通常のファイルでない、大きすぎる、解析できない
    Unusable(String),
    /// 読めるが、こちらが知るより新しい版のビルドが書いたもの (`version`)。壊れてはいないので、
    /// 解釈も、書き直しも、脇への移動もしない。値は、ファイルの版
    Newer(u64),
}

/// 書き直しが、新しい版のファイルのために断られたときのエラー (`ErrorKind::Unsupported`)
#[derive(Debug)]
struct NewerVersion(String);

impl std::fmt::Display for NewerVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for NewerVersion {}

pub fn newer_error(file: &Path, found: u64, known: u32) -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        NewerVersion(format!(
            "{} was written by a newer version of the app (format {found}, this build knows {known}); left as it is",
            file.display()
        )),
    )
}

/// OS が機能を持たない Unsupported と、新しい版を守るための拒否を混同しない。
pub fn is_newer_error(err: &std::io::Error) -> bool {
    err.get_ref()
        .is_some_and(|inner| inner.is::<NewerVersion>())
}

/// 中身が `known` より新しい `version` を持つか。最上位が JSON のオブジェクトのときだけ見る
/// (欄を読み飛ばすだけで、中身を貯めない)。型が合わない `version` は新しいとはみなさず、
/// 本来の読み込みで使えないものになる
pub fn newer_version(data: &[u8], known: u32) -> Option<u64> {
    newer_version_in(io::Cursor::new(data), known)
}

/// ストリームから `known` より新しい `version` を持つかを調べる。ファイル全体をメモリに載せずに
/// 判定できる
fn newer_version_in<R: BufRead>(mut reader: R, known: u32) -> Option<u64> {
    #[derive(serde::Deserialize)]
    struct Probe {
        version: Option<serde_json::Value>,
    }
    loop {
        let buf = reader.fill_buf().ok()?;
        if buf.is_empty() {
            return None;
        }
        if let Some(pos) = buf.iter().position(|b| !b.is_ascii_whitespace()) {
            let first = buf[pos];
            reader.consume(pos);
            if first != b'{' {
                return None;
            }
            break;
        }
        let len = buf.len();
        reader.consume(len);
    }
    let probe: Probe = serde_json::from_reader(reader).ok()?;
    probe.version?.as_u64().filter(|v| *v > u64::from(known))
}

/// ディスクにあるままのファイル。無ければ `T::default()`。版は見ない
pub fn read_json<T: DeserializeOwned + Default>(
    file: &Path,
    max_bytes: u64,
) -> Result<T, ReadError> {
    read_checked(file, max_bytes, None)
}

/// `read_json` と同じだが、`known` より新しい `version` のファイルは `ReadError::Newer`
pub fn read_versioned<T: DeserializeOwned + Default>(
    file: &Path,
    max_bytes: u64,
    known: u32,
) -> Result<T, ReadError> {
    read_checked(file, max_bytes, Some(known))
}

#[derive(Default)]
struct VersionProbe {
    version: Option<u64>,
    seen: bool,
    duplicate: bool,
}

/// 最上位の JSON オブジェクトを 1 回だけ読みながら `version` を控えるラッパ。
/// 通常のファイルは 1 回の解析で終え、新しい版で形が変わって `T` として読めないときだけ
/// [`newer_version`] で確かめる。
struct TopLevelVersionCheck<'a, D> {
    de: D,
    probe: &'a mut VersionProbe,
}

macro_rules! forward_deserializer {
    ($($method:ident ($($arg:ident : $ty:ty),*)),* $(,)?) => {
        $(
            fn $method<V: Visitor<'de>>(self, $($arg: $ty,)* visitor: V) -> Result<V::Value, Self::Error> {
                self.de.$method($($arg,)* visitor)
            }
        )*
    };
}

impl<'de, D: Deserializer<'de>> Deserializer<'de> for TopLevelVersionCheck<'_, D> {
    type Error = D::Error;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        self.de.deserialize_any(TopLevelVisitor {
            visitor,
            probe: self.probe,
        })
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        self.de.deserialize_option(TopLevelVisitor {
            visitor,
            probe: self.probe,
        })
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(
        self,
        name: &'static str,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        self.de.deserialize_newtype_struct(
            name,
            TopLevelVisitor {
                visitor,
                probe: self.probe,
            },
        )
    }

    fn deserialize_map<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        self.de.deserialize_map(TopLevelVisitor {
            visitor,
            probe: self.probe,
        })
    }

    fn deserialize_struct<V: Visitor<'de>>(
        self,
        name: &'static str,
        fields: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        self.de.deserialize_struct(
            name,
            fields,
            TopLevelVisitor {
                visitor,
                probe: self.probe,
            },
        )
    }

    forward_deserializer!(
        deserialize_bool(),
        deserialize_i8(),
        deserialize_i16(),
        deserialize_i32(),
        deserialize_i64(),
        deserialize_u8(),
        deserialize_u16(),
        deserialize_u32(),
        deserialize_u64(),
        deserialize_f32(),
        deserialize_f64(),
        deserialize_char(),
        deserialize_str(),
        deserialize_string(),
        deserialize_bytes(),
        deserialize_byte_buf(),
        deserialize_unit(),
        deserialize_unit_struct(name: &'static str),
        deserialize_seq(),
        deserialize_tuple(len: usize),
        deserialize_tuple_struct(name: &'static str, len: usize),
        deserialize_identifier(),
        deserialize_ignored_any(),
    );

    fn deserialize_enum<V: Visitor<'de>>(
        self,
        name: &'static str,
        variants: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        self.de.deserialize_enum(name, variants, visitor)
    }
}

struct TopLevelVisitor<'a, V> {
    visitor: V,
    probe: &'a mut VersionProbe,
}

impl<'de, V: Visitor<'de>> Visitor<'de> for TopLevelVisitor<'_, V> {
    type Value = V::Value;

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        self.visitor.expecting(formatter)
    }

    fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<Self::Value, E> {
        self.visitor.visit_bool(v)
    }

    fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Self::Value, E> {
        self.visitor.visit_i64(v)
    }

    fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Self::Value, E> {
        self.visitor.visit_u64(v)
    }

    fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Self::Value, E> {
        self.visitor.visit_f64(v)
    }

    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
        self.visitor.visit_str(v)
    }

    fn visit_borrowed_str<E: serde::de::Error>(self, v: &'de str) -> Result<Self::Value, E> {
        self.visitor.visit_borrowed_str(v)
    }

    fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Self::Value, E> {
        self.visitor.visit_string(v)
    }

    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        self.visitor.visit_none()
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        self.visitor.visit_some(TopLevelVersionCheck {
            de: deserializer,
            probe: self.probe,
        })
    }

    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        self.visitor.visit_unit()
    }

    fn visit_newtype_struct<D: Deserializer<'de>>(
        self,
        deserializer: D,
    ) -> Result<Self::Value, D::Error> {
        self.visitor.visit_newtype_struct(TopLevelVersionCheck {
            de: deserializer,
            probe: self.probe,
        })
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, seq: A) -> Result<Self::Value, A::Error> {
        self.visitor.visit_seq(seq)
    }

    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
        self.visitor.visit_map(VersionCheckMapAccess {
            map,
            probe: self.probe,
            pending_version: false,
        })
    }
}

struct VersionCheckMapAccess<'a, A> {
    map: A,
    probe: &'a mut VersionProbe,
    pending_version: bool,
}

impl<'de, A: MapAccess<'de>> MapAccess<'de> for VersionCheckMapAccess<'_, A> {
    type Error = A::Error;

    fn next_key_seed<K: DeserializeSeed<'de>>(
        &mut self,
        seed: K,
    ) -> Result<Option<K::Value>, Self::Error> {
        let Some(key) = self.map.next_key::<std::borrow::Cow<'de, str>>()? else {
            return Ok(None);
        };
        self.pending_version = key == "version";
        seed.deserialize(key.as_ref().into_deserializer()).map(Some)
    }

    fn next_value_seed<V: DeserializeSeed<'de>>(
        &mut self,
        seed: V,
    ) -> Result<V::Value, Self::Error> {
        if !self.pending_version {
            return self.map.next_value_seed(seed);
        }
        self.pending_version = false;
        let value = self.map.next_value::<serde_json::Value>()?;
        if self.probe.seen {
            self.probe.duplicate = true;
        } else {
            self.probe.seen = true;
            self.probe.version = value.as_u64();
        }
        seed.deserialize(value).map_err(serde::de::Error::custom)
    }
}

/// 読み取りバイト数を上限までに制限するラッパ。ファイル全体をメモリに載せずに上限を守る
struct LimitedReader<R> {
    inner: R,
    remaining: u64,
    exceeded: bool,
}

impl<R: Read> LimitedReader<R> {
    fn new(inner: R, limit: u64) -> Self {
        Self {
            inner,
            remaining: limit,
            exceeded: false,
        }
    }
}

impl<R: Read> Read for LimitedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.exceeded {
            return Err(io::Error::other("file size exceeded limit while reading"));
        }
        if buf.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            let mut probe = [0u8; 1];
            if self.inner.read(&mut probe)? > 0 {
                self.exceeded = true;
                return Err(io::Error::other("file size exceeded limit while reading"));
            }
            return Ok(0);
        }
        let max = (buf.len() as u64).min(self.remaining) as usize;
        let read = self.inner.read(&mut buf[..max])?;
        self.remaining -= read as u64;
        Ok(read)
    }
}

/// 書き出しバイト数を上限までに制限するラッパ。大きな JSON を丸ごとメモリに載せずに上限を守る
struct LimitedWriter<W> {
    inner: W,
    remaining: u64,
    exceeded: bool,
}

impl<W: Write> LimitedWriter<W> {
    fn new(inner: W, limit: u64) -> Self {
        Self {
            inner,
            remaining: limit,
            exceeded: false,
        }
    }
}

impl<W: Write> Write for LimitedWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.exceeded || bytes.len() as u64 > self.remaining {
            self.exceeded = true;
            return Err(io::Error::new(
                io::ErrorKind::StorageFull,
                "JSON data exceeds its size limit",
            ));
        }
        let written = self.inner.write(bytes)?;
        self.remaining -= written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

const STREAM_BUF_BYTES: usize = 64 * 1024;

fn read_checked<T: DeserializeOwned + Default>(
    file: &Path,
    max_bytes: u64,
    known: Option<u32>,
) -> Result<T, ReadError> {
    let meta = match fs::symlink_metadata(file) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(T::default()),
        Err(err) => return Err(ReadError::Io(err)),
    };
    if !meta.file_type().is_file() {
        return Err(ReadError::Unusable("not a regular file".into()));
    }
    if meta.len() > max_bytes {
        return Err(ReadError::Unusable(format!("{} bytes", meta.len())));
    }
    let mut handle = fs::File::open(file).map_err(ReadError::Io)?;
    let opened_meta = handle.metadata().map_err(ReadError::Io)?;
    if !opened_meta.file_type().is_file() {
        return Err(ReadError::Unusable("not a regular file".into()));
    }
    if opened_meta.len() > max_bytes {
        return Err(ReadError::Unusable(format!("{} bytes", opened_meta.len())));
    }

    let Some(known) = known else {
        let mut reader =
            BufReader::with_capacity(STREAM_BUF_BYTES, LimitedReader::new(&handle, max_bytes));
        let mut de = serde_json::Deserializer::from_reader(&mut reader);
        return match T::deserialize(&mut de).and_then(|value| de.end().map(|()| value)) {
            Ok(value) => Ok(value),
            Err(_) if reader.get_ref().exceeded => {
                Err(ReadError::Unusable(format!("over {max_bytes} bytes")))
            }
            Err(err) if err.is_io() => Err(ReadError::Io(err.into())),
            Err(err) => Err(ReadError::Unusable(err.to_string())),
        };
    };

    let mut probe = VersionProbe::default();
    let mut reader =
        BufReader::with_capacity(STREAM_BUF_BYTES, LimitedReader::new(&handle, max_bytes));
    let parsed = (|| -> Result<T, serde_json::Error> {
        let mut de = serde_json::Deserializer::from_reader(&mut reader);
        let value = T::deserialize(TopLevelVersionCheck {
            de: &mut de,
            probe: &mut probe,
        })?;
        de.end()?;
        Ok(value)
    })();
    let exceeded = reader.get_ref().exceeded;
    drop(reader);

    match parsed {
        Ok(value) => {
            if !probe.duplicate {
                if let Some(found) = probe.version.filter(|&v| v > u64::from(known)) {
                    return Err(ReadError::Newer(found));
                }
            }
            Ok(value)
        }
        Err(_) if exceeded => Err(ReadError::Unusable(format!("over {max_bytes} bytes"))),
        Err(err) if err.is_io() => Err(ReadError::Io(err.into())),
        Err(err) => {
            if handle.seek(SeekFrom::Start(0)).is_ok() {
                let probe_reader = BufReader::with_capacity(
                    STREAM_BUF_BYTES,
                    LimitedReader::new(&handle, max_bytes),
                );
                if let Some(found) = newer_version_in(probe_reader, known) {
                    return Err(ReadError::Newer(found));
                }
            }
            Err(ReadError::Unusable(err.to_string()))
        }
    }
}

/// 書き直すために読んだファイル。今読めないものは空のファイルではなくエラーにし、
/// 使えないものは先に脇へ移す。どちらも、本 1 冊だけのファイルで置き換えられないように。
/// `known` より新しい `version` のファイルは、脇へ移さず書き直しを断る
/// (`ErrorKind::Unsupported` のエラー)。
pub fn read_versioned_for_update<T: DeserializeOwned + Default>(
    file: &Path,
    max_bytes: u64,
    known: u32,
) -> std::io::Result<T> {
    for_update(read_versioned(file, max_bytes, known), file, known)
}

fn for_update<T: Default>(
    read: Result<T, ReadError>,
    file: &Path,
    known: u32,
) -> std::io::Result<T> {
    match read {
        Ok(value) => Ok(value),
        Err(ReadError::Io(err)) => Err(err),
        Err(ReadError::Newer(found)) => Err(newer_error(file, found, known)),
        Err(ReadError::Unusable(reason)) => {
            let aside = set_aside(file)?;
            log::warn!(
                "{} could not be used ({reason}); moved to {} and started afresh",
                file.display(),
                aside.display()
            );
            Ok(T::default())
        }
    }
}

/// サイズ上限つきの JSON 書き出しの失敗。アプリのサイズ上限超過と、OS のディスク容量不足を含む
/// 実際の I/O エラーを明確に分ける。
#[derive(Debug)]
pub enum WriteError {
    /// JSON が `max_bytes` を超えた (元のファイルは変更していない)
    LimitExceeded,
    /// ディスク容量不足を含む実際の I/O エラーやシリアライズ失敗
    Io(io::Error),
}

impl WriteError {
    pub fn into_io(self) -> io::Error {
        match self {
            Self::LimitExceeded => io::Error::new(
                io::ErrorKind::StorageFull,
                "JSON data exceeds its size limit",
            ),
            Self::Io(err) => err,
        }
    }
}

/// `value` を整形した JSON で書き、ファイルをまるごと置き換える。
pub fn write_json<T: Serialize>(file: &Path, value: &T) -> std::io::Result<()> {
    write_json_within(file, value, u64::MAX).map_err(WriteError::into_io)
}

/// `value` を整形した JSON で一時ファイルへ直接ストリーム書き出しし、ファイルを置き換える。
/// `max_bytes` を超えた場合は `WriteError::LimitExceeded` を返し、元のファイルは変更しない。
pub fn write_json_within<T: Serialize>(
    file: &Path,
    value: &T,
    max_bytes: u64,
) -> Result<(), WriteError> {
    write_json_stream(file, value, max_bytes, true)
}

/// `value` を詰めた JSON で一時ファイルへ直接ストリーム書き出しし、ファイルを置き換える。
/// `max_bytes` を超えた場合は `WriteError::LimitExceeded` を返し、元のファイルは変更しない。
pub fn write_json_compact_within<T: Serialize>(
    file: &Path,
    value: &T,
    max_bytes: u64,
) -> Result<(), WriteError> {
    write_json_stream(file, value, max_bytes, false)
}

fn write_json_to_writer<T: Serialize, W: Write>(
    inner: W,
    value: &T,
    max_bytes: u64,
    pretty: bool,
) -> Result<(), WriteError> {
    let mut writer =
        LimitedWriter::new(BufWriter::with_capacity(STREAM_BUF_BYTES, inner), max_bytes);
    let result = if pretty {
        serde_json::to_writer_pretty(&mut writer, value)
    } else {
        serde_json::to_writer(&mut writer, value)
    };
    if let Err(err) = result {
        if writer.exceeded {
            return Err(WriteError::LimitExceeded);
        }
        return Err(WriteError::Io(if err.is_io() {
            err.into()
        } else {
            io::Error::other(err)
        }));
    }
    writer.flush().map_err(WriteError::Io)?;
    Ok(())
}

fn write_json_stream<T: Serialize>(
    file: &Path,
    value: &T,
    max_bytes: u64,
    pretty: bool,
) -> Result<(), WriteError> {
    if let Some(dir) = file.parent() {
        ensure_private_dir(dir).map_err(WriteError::Io)?;
    }
    let mut limit_exceeded = false;
    let outcome = replace_private_file_atomically(file, |handle| {
        match write_json_to_writer(handle, value, max_bytes, pretty) {
            Ok(()) => Ok(true),
            Err(WriteError::LimitExceeded) => {
                limit_exceeded = true;
                Err(io::Error::new(
                    io::ErrorKind::StorageFull,
                    "JSON data exceeds its size limit",
                ))
            }
            Err(WriteError::Io(err)) => Err(err),
        }
    });
    match outcome {
        Ok(()) => Ok(()),
        Err(_) if limit_exceeded => Err(WriteError::LimitExceeded),
        Err(err) => Err(WriteError::Io(err)),
    }
}

/// `data` を `file` に書く。フォルダは、この利用者だけのものとして作る。
pub fn write_private(file: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        ensure_private_dir(dir)?;
    }
    write_private_file_atomically(file, data)
}

/// ファイルを、隣の専用の名前 (`reading-state.1767225600.broken.json` など) に移し、
/// 移した先を返す。
fn set_aside(file: &Path) -> std::io::Result<PathBuf> {
    let dir = file.parent().unwrap_or_else(|| Path::new("."));
    let stem = file
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut aside = dir.join(format!("{stem}.{secs}.broken.json"));
    let mut n = 1;
    while fs::symlink_metadata(&aside).is_ok() {
        aside = dir.join(format!("{stem}.{secs}-{n}.broken.json"));
        n += 1;
    }
    fs::rename(file, &aside)?;
    Ok(aside)
}

/// 読書の習慣は個人的なものなので、フォルダは利用者だけのものにする。
pub fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// 一時ファイルに書いてから置き換え、Hayate Library が書きかけのファイルを
/// 読むことがないようにする。
pub fn write_private_file_atomically(file: &Path, data: &[u8]) -> std::io::Result<()> {
    replace_private_file_atomically(file, |handle| {
        handle.write_all(data)?;
        Ok(true)
    })
}

/// 一時ファイルに準備してから `sync_all` と `rename` で原子的に置き換える。
/// 途中で失敗・中断した場合は一時ファイルを消し、元のファイルには一切触れない。
fn replace_private_file_atomically(
    file: &Path,
    prepare: impl FnOnce(&mut fs::File) -> std::io::Result<bool>,
) -> std::io::Result<()> {
    let dir = file.parent().unwrap_or_else(|| Path::new("."));
    let name = file
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!(".{name}.{}.{nanos}.tmp", std::process::id()));

    let mut options = fs::OpenOptions::new();
    // create_new: 既存のファイルやシンボリックリンクを通して書かない
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let result = (|| {
        let mut handle = options.open(&tmp)?;
        if !prepare(&mut handle)? {
            return Ok(false);
        }
        handle.sync_all()?;
        drop(handle);
        fs::rename(&tmp, file)?;
        Ok(true)
    })();
    if !matches!(result, Ok(true)) {
        let _ = fs::remove_file(&tmp);
    }
    result.map(|_| ())
}

/// 制御文字があると、共有ファイルが両方のアプリにとって読みにくくなる。長さの上限で、本 1
/// 冊がファイルを埋めないようにする。
pub fn clamp_text(mut value: String, max_chars: usize) -> String {
    let mut cut_at = None;
    let mut has_control = false;
    for (count, (byte_idx, ch)) in value.char_indices().enumerate() {
        if count == max_chars {
            cut_at = Some(byte_idx);
            break;
        }
        if ch.is_control() {
            has_control = true;
        }
    }
    if !has_control {
        if let Some(end) = cut_at {
            value.truncate(end);
        }
        return value;
    }
    let slice = match cut_at {
        Some(end) => &value[..end],
        None => value.as_str(),
    };
    let mut out = String::with_capacity(slice.len());
    for ch in slice.chars() {
        out.push(if ch.is_control() { ' ' } else { ch });
    }
    out
}

/// 人が書いた文章は改行とタブを残すが、ほかの制御文字は除く。共有ファイルのほかの文字列と
/// 同じ。
pub fn clamp_prose(value: String, max_chars: usize) -> String {
    let cleaned: String = value
        .replace("\r\n", "\n")
        .chars()
        .map(|c| {
            if c.is_control() && c != '\n' && c != '\t' {
                ' '
            } else {
                c
            }
        })
        .take(max_chars)
        .collect();
    cleaned.trim_end().to_string()
}

pub fn clamp_fraction(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default, serde::Deserialize, Serialize, PartialEq, Debug)]
    struct Sample {
        value: u32,
    }

    #[test]
    fn a_missing_file_reads_as_empty_and_a_written_one_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("nested").join("sample.json");
        assert_eq!(read_json::<Sample>(&file, 1024).unwrap(), Sample::default());

        write_json(&file, &Sample { value: 7 }).unwrap();
        assert_eq!(
            read_json::<Sample>(&file, 1024).unwrap(),
            Sample { value: 7 }
        );
    }

    #[test]
    fn a_broken_file_is_set_aside_before_it_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.json");
        fs::write(&file, b"{ not json").unwrap();

        assert!(matches!(
            read_json::<Sample>(&file, 1024),
            Err(ReadError::Unusable(_))
        ));
        assert_eq!(
            read_versioned_for_update::<Sample>(&file, 1024, 1).unwrap(),
            Sample::default()
        );
        let aside: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(aside.len(), 1);
        assert!(aside[0].starts_with("sample.") && aside[0].ends_with(".broken.json"));
    }

    #[test]
    fn a_file_too_big_to_be_ours_is_not_read() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.json");
        fs::write(&file, br#"{"value": 1}"#).unwrap();
        assert!(matches!(
            read_json::<Sample>(&file, 4),
            Err(ReadError::Unusable(_))
        ));
    }

    #[test]
    fn text_is_bounded_and_prose_keeps_its_lines() {
        assert_eq!(clamp_text("a\nb\u{7}c".into(), 10), "a b c");
        assert_eq!(clamp_text("長".repeat(5), 3), "長長長");
        assert_eq!(clamp_text("そのまま".into(), 10), "そのまま");
        assert_eq!(clamp_text("abc\n".into(), 3), "abc");
        assert_eq!(clamp_text("\n".into(), 0), "");
        assert_eq!(
            clamp_prose("一行目\r\n二行目\t終わり\u{7}\n\n".into(), 100),
            "一行目\n二行目\t終わり"
        );
        assert_eq!(clamp_fraction(f64::NAN), 0.0);
        assert_eq!(clamp_fraction(7.0), 1.0);
    }

    #[test]
    fn a_broken_file_is_set_aside_once_not_at_every_start() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.json");
        fs::write(&file, b"{ not json").unwrap();
        for round in 0..3 {
            let read = read_versioned_for_update::<Sample>(&file, 1024, 1).unwrap();
            // 空から始めた後の書き込み (次の起動のときには、ファイルは壊れていない)
            assert_eq!(
                read,
                if round == 0 {
                    Sample::default()
                } else {
                    Sample { value: 1 }
                }
            );
            fs::write(&file, br#"{"value": 1}"#).unwrap();
        }
        // 読むだけ (表示や取り込み) では、何も移さない
        fs::write(&file, b"{ not json").unwrap();
        for _ in 0..3 {
            let _ = read_versioned::<Sample>(&file, 1024, 1);
        }
        let asides = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".broken.json"))
            .count();
        assert_eq!(asides, 1, "only the first broken file was set aside");
        assert!(file.exists());
    }

    #[test]
    fn a_newer_file_is_not_read_written_over_or_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.json");
        let body = br#"{"version": 9, "value": "a shape this build does not know"}"#;
        fs::write(&file, body).unwrap();

        assert!(matches!(
            read_versioned::<Sample>(&file, 1024, 1),
            Err(ReadError::Newer(9))
        ));
        let err = read_versioned_for_update::<Sample>(&file, 1024, 1).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(fs::read(&file).unwrap(), body);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);

        // 同じ版・古い版・版の無いものは、今までどおり読む
        for ok in [r#"{"version": 1, "value": 3}"#, r#"{"value": 3}"#] {
            fs::write(&file, ok).unwrap();
            assert_eq!(
                read_versioned::<Sample>(&file, 1024, 1).unwrap(),
                Sample { value: 3 }
            );
        }
        // 版を見ない読み方 (版の無いファイル) は、版があっても読む
        fs::write(&file, br#"{"version": 9, "value": 3}"#).unwrap();
        assert_eq!(
            read_json::<Sample>(&file, 1024).unwrap(),
            Sample { value: 3 }
        );
        // 互換のある形でも版が新しければ 1 回の解析で Newer を返す (`Option<T>` でも同じ)
        assert!(matches!(
            read_versioned::<Sample>(&file, 1024, 1),
            Err(ReadError::Newer(9))
        ));
        assert!(matches!(
            read_versioned::<Option<Sample>>(&file, 1024, 1),
            Err(ReadError::Newer(9))
        ));
        fs::write(&file, b"null").unwrap();
        assert_eq!(
            read_versioned::<Option<Sample>>(&file, 1024, 1).unwrap(),
            None
        );
    }

    #[test]
    fn a_broken_file_is_still_set_aside_when_versions_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.json");
        for (n, broken) in [
            &b""[..],
            b"{\"version\": 1, \"va",
            b"\xef\xbb\xbf{\"value\": 3}",
            b"\xff\xfe{\0\"\0v\0",
            b"{\"value\": \"\x93\xfa\x96\x7b\"}",
        ]
        .into_iter()
        .enumerate()
        {
            fs::write(&file, broken).unwrap();
            assert_eq!(
                read_versioned_for_update::<Sample>(&file, 1024, 1).unwrap(),
                Sample::default()
            );
            assert!(!file.exists(), "case {n}");
            let aside: Vec<_> = fs::read_dir(dir.path()).unwrap().flatten().collect();
            assert_eq!(aside.len(), n + 1, "case {n}");
        }
    }

    #[test]
    fn streaming_write_enforces_limit_without_touching_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.json");
        write_json(&file, &Sample { value: 7 }).unwrap();
        let original = fs::read(&file).unwrap();

        let err = write_json_within(&file, &Sample { value: 99 }, 4).unwrap_err();
        assert!(matches!(err, WriteError::LimitExceeded));
        assert_eq!(fs::read(&file).unwrap(), original);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);

        let err = write_json_compact_within(&file, &Sample { value: 99 }, 4).unwrap_err();
        assert!(matches!(err, WriteError::LimitExceeded));
        assert_eq!(fs::read(&file).unwrap(), original);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn streaming_write_distinguishes_os_storage_full_from_size_limit() {
        struct AlwaysFull;
        impl Write for AlwaysFull {
            fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
                Err(io::Error::new(
                    io::ErrorKind::StorageFull,
                    "no space left on device",
                ))
            }

            fn flush(&mut self) -> io::Result<()> {
                Err(io::Error::new(
                    io::ErrorKind::StorageFull,
                    "no space left on device",
                ))
            }
        }

        let err = write_json_to_writer(AlwaysFull, &Sample { value: 7 }, 1024, true).unwrap_err();
        match err {
            WriteError::Io(io_err) => assert_eq!(io_err.kind(), io::ErrorKind::StorageFull),
            WriteError::LimitExceeded => {
                panic!("OS StorageFull must not be treated as LimitExceeded")
            }
        }
    }
}

/// 自分より新しい版のファイルの見本 (shared-format/vectors/newer-version.json)。Hayate Library の
/// private_file.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{array, number, string, vectors};

    #[test]
    fn a_newer_version_is_told_from_the_rest() {
        let found = vectors("newer-version");
        for case in array(&found["probe"], "probe") {
            let name = string(&case["name"], "name");
            let json = string(&case["json"], "json");
            let known = number(&case["known"], "known") as u32;
            assert_eq!(
                newer_version(json.as_bytes(), known).is_some(),
                case["newer"].as_bool().expect("newer"),
                "newer-version.json: {name}"
            );
        }
    }
}
