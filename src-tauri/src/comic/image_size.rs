//! 画像の画素の大きさ。ファイルの先頭のバイトから読む。
//!
//! 漫画のページは画像の大きさの固定レイアウトのページとして組み、2 つの数を知るために
//! JPEG をまるごと展開するのは無駄になる。ページになるどの形式も、先頭の近くに大きさを
//! 書いている。見るのはヘッダに要るだけのバイトで、解析できないものは「分からない」。

/// 幅と高さ (画素)。バイトが言っていなければ None。
pub fn image_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let size = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        png(bytes)
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        gif(bytes)
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        jpeg(bytes)
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        webp(bytes)
    } else {
        None
    };
    size.filter(|&(w, h)| w > 0 && h > 0)
}

fn be16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_be_bytes(
        bytes.get(at..at + 2)?.try_into().ok()?,
    )))
}

fn le16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes(
        bytes.get(at..at + 2)?.try_into().ok()?,
    )))
}

fn be32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn le24(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at + 3)?;
    Some(u32::from(b[0]) | u32::from(b[1]) << 8 | u32::from(b[2]) << 16)
}

/// IHDR はいつも最初のチャンク
fn png(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    Some((be32(bytes, 16)?, be32(bytes, 20)?))
}

fn gif(bytes: &[u8]) -> Option<(u32, u32)> {
    Some((le16(bytes, 6)?, le16(bytes, 8)?))
}

/// 最初のフレームの始まりの印まで、セグメントをたどる。EXIF のデータと
/// 縮小画像はその前にあるので、かなり奥のこともある。
fn jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    loop {
        // 印の前の詰め物のバイトは許される
        while *bytes.get(at)? == 0xFF && *bytes.get(at + 1)? == 0xFF {
            at += 1;
        }
        if *bytes.get(at)? != 0xFF {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        match marker {
            // SOF0..SOF15。ただし DHT (C4)・JPG (C8)・DAC (CC) は除く
            0xC0..=0xCF if !matches!(marker, 0xC4 | 0xC8 | 0xCC) => {
                return Some((be16(bytes, at + 7)?, be16(bytes, at + 5)?));
            }
            // 長さを持たない印
            0xD0..=0xD9 | 0x01 => at += 2,
            _ => at += 2 + usize::try_from(be16(bytes, at + 2)?).ok()?,
        }
    }
}

fn webp(bytes: &[u8]) -> Option<(u32, u32)> {
    match bytes.get(12..16)? {
        // 非可逆: キーフレームのヘッダ、次に 14 ビットの大きさ
        b"VP8 " => Some((le16(bytes, 26)? & 0x3FFF, le16(bytes, 28)? & 0x3FFF)),
        // 可逆: 署名のバイト、次に 1 を引いた 14 ビットの大きさを詰めたもの
        b"VP8L" => {
            let b = bytes.get(21..25)?;
            let bits = u32::from(b[0])
                | u32::from(b[1]) << 8
                | u32::from(b[2]) << 16
                | u32::from(b[3]) << 24;
            Some(((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1))
        }
        // 拡張: 1 を引いたキャンバスの大きさ。それぞれ 24 ビット
        b"VP8X" => Some((le24(bytes, 24)? + 1, le24(bytes, 27)? + 1)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_png() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&800u32.to_be_bytes());
        png.extend_from_slice(&1200u32.to_be_bytes());
        assert_eq!(image_size(&png), Some((800, 1200)));
    }

    #[test]
    fn reads_a_gif() {
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&320u16.to_le_bytes());
        gif.extend_from_slice(&240u16.to_le_bytes());
        assert_eq!(image_size(&gif), Some((320, 240)));
    }

    #[test]
    fn reads_a_jpeg_past_its_exif_segment() {
        let mut jpeg = vec![0xFF, 0xD8];
        // 10 バイトの中身を持つ APP1
        jpeg.extend_from_slice(&[0xFF, 0xE1, 0x00, 0x0C]);
        jpeg.extend_from_slice(&[0; 10]);
        // SOF0: 長さ、精度、高さ、幅
        jpeg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
        jpeg.extend_from_slice(&1600u16.to_be_bytes());
        jpeg.extend_from_slice(&1000u16.to_be_bytes());
        assert_eq!(image_size(&jpeg), Some((1000, 1600)));
    }

    #[test]
    fn reads_the_three_kinds_of_webp() {
        let header = |kind: &[u8]| {
            let mut webp = b"RIFF\0\0\0\0WEBP".to_vec();
            webp.extend_from_slice(kind);
            webp.extend_from_slice(&[0; 4]);
            webp
        };
        // フレームのタグ、開始コード、次に幅と高さ
        let mut lossy = header(b"VP8 ");
        lossy.extend_from_slice(&[0, 0, 0, 0x9d, 0x01, 0x2a]);
        lossy.extend_from_slice(&640u16.to_le_bytes());
        lossy.extend_from_slice(&480u16.to_le_bytes());
        assert_eq!(image_size(&lossy), Some((640, 480)));

        let mut lossless = header(b"VP8L");
        lossless.push(0x2f);
        let bits: u32 = (100 - 1) | ((50 - 1) << 14);
        lossless.extend_from_slice(&bits.to_le_bytes());
        assert_eq!(image_size(&lossless), Some((100, 50)));

        let mut extended = header(b"VP8X");
        extended.extend_from_slice(&[0; 4]);
        extended.extend_from_slice(&[0xFF, 0x03, 0x00, 0xFF, 0x05, 0x00]);
        assert_eq!(image_size(&extended), Some((1024, 1536)));
    }

    #[test]
    fn anything_else_is_unknown() {
        assert_eq!(image_size(b""), None);
        assert_eq!(image_size(b"<svg/>"), None);
        assert_eq!(image_size(&[0xFF, 0xD8, 0xFF]), None);
        // 途中で切れたセグメントは、終わりを越えて読まない
        assert_eq!(image_size(&[0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF]), None);
    }
}
