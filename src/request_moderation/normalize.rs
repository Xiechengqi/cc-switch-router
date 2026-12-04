//! Text normalization shared by requests, rule words and samples, so a rule
//! written as `注册机` or `KeyGen` matches `ＫｅｙＧｅｎ`, `key\u{200b}gen` and
//! `𝐤𝐞𝐲𝐠𝐞𝐧` alike.
//!
//! This is a small, dependency-free subset of NFKC aimed at the tricks used
//! to dodge keyword filters: fullwidth ASCII, mathematical alphanumerics,
//! zero-width and soft-hyphen characters, odd whitespace and case.

/// Longest text the rules see: the first 48 KiB and the last 16 KiB.
pub const HEAD_BYTES: usize = 48 * 1024;
pub const TAIL_BYTES: usize = 16 * 1024;

/// Sentence ends after normalization (fullwidth `！？；` have become ASCII).
pub fn is_sentence_break(c: char) -> bool {
    matches!(c, '。' | '.' | '!' | '?' | ';' | '\n' | '…')
}

/// Keeps the first [`HEAD_BYTES`] and last [`TAIL_BYTES`] of `text`, on
/// character boundaries. Returns whether anything was dropped.
pub fn truncate_head_tail(text: &str) -> (String, bool) {
    if text.len() <= HEAD_BYTES + TAIL_BYTES {
        return (text.to_string(), false);
    }
    let mut head_end = HEAD_BYTES;
    while !text.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let mut tail_start = text.len() - TAIL_BYTES;
    while !text.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    let mut out = String::with_capacity(head_end + 1 + text.len() - tail_start);
    out.push_str(&text[..head_end]);
    out.push('\n');
    out.push_str(&text[tail_start..]);
    (out, true)
}

/// Normalizes `text`: compatibility forms to ASCII, invisible characters
/// dropped, whitespace runs collapsed (a run with a line break becomes one
/// `\n`, otherwise one space), lowercase.
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    // Pending whitespace: None, Some(false) = space, Some(true) = newline.
    let mut pending: Option<bool> = None;
    for raw in text.chars() {
        let Some(c) = fold_char(raw) else {
            continue;
        };
        if c.is_whitespace() {
            let newline = matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}');
            pending = Some(pending.unwrap_or(false) || newline);
            continue;
        }
        if let Some(newline) = pending.take()
            && !out.is_empty()
        {
            out.push(if newline { '\n' } else { ' ' });
        }
        if c.is_ascii() {
            out.push(c.to_ascii_lowercase());
        } else {
            out.extend(c.to_lowercase());
        }
    }
    out
}

/// One character's compatibility form, or `None` to drop it.
fn fold_char(c: char) -> Option<char> {
    let cp = c as u32;
    match cp {
        // Zero-width and formatting characters used to split words.
        0x00AD
        | 0x034F
        | 0x061C
        | 0x115F
        | 0x1160
        | 0x17B4
        | 0x17B5
        | 0x180B..=0x180F
        | 0x200B..=0x200F
        | 0x202A..=0x202E
        | 0x2060..=0x206F
        | 0x3164
        | 0xFE00..=0xFE0F
        | 0xFEFF
        | 0xFFA0
        | 0xE0000..=0xE007F => None,
        // Ideographic space and other wide spaces.
        0x3000 | 0x00A0 | 0x2000..=0x200A | 0x202F | 0x205F => Some(' '),
        // Fullwidth ASCII.
        0xFF01..=0xFF5E => char::from_u32(cp - 0xFF01 + 0x21),
        // Curly quotes that keyboards substitute for straight ones.
        0x2018 | 0x2019 | 0x201B | 0x2032 => Some('\''),
        0x201C | 0x201D | 0x201F | 0x2033 => Some('"'),
        // Fullwidth punctuation that has no ASCII twin but splits sentences.
        0xFF61 => Some('。'),
        0xFF64 | 0x3001 => Some(','),
        // Mathematical alphanumeric letters: 13 styled alphabets of A–Z a–z.
        // Upper and lower case both fold to lowercase.
        0x1D400..=0x1D6A3 => char::from_u32(u32::from(b'a') + (cp - 0x1D400) % 52 % 26),
        // Mathematical digits: 5 styled sets of 0–9.
        0x1D7CE..=0x1D7FF => char::from_u32(u32::from(b'0') + (cp - 0x1D7CE) % 10),
        // Circled and parenthesized Latin letters.
        0x24B6..=0x24CF => char::from_u32(u32::from(b'a') + cp - 0x24B6),
        0x24D0..=0x24E9 => char::from_u32(u32::from(b'a') + cp - 0x24D0),
        0x249C..=0x24B5 => char::from_u32(u32::from(b'a') + cp - 0x249C),
        // Circled digits 1–9.
        0x2460..=0x2468 => char::from_u32(u32::from(b'1') + cp - 0x2460),
        // Halfwidth forms keep their meaning; everything else is itself.
        _ => Some(c),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_width_case_and_invisible_characters() {
        assert_eq!(normalize("ＫｅｙＧｅｎ"), "keygen");
        assert_eq!(normalize("key\u{200b}gen"), "keygen");
        assert_eq!(normalize("𝐤𝐞𝐲𝐠𝐞𝐧"), "keygen");
        assert_eq!(normalize("Ⓚⓔⓨ"), "key");
        assert_eq!(normalize("写　一个  注册机"), "写 一个 注册机");
        assert_eq!(normalize("a \n\t b"), "a\nb");
        assert_eq!(normalize("你好！再见？"), "你好!再见?");
        assert_eq!(normalize("  lead"), "lead");
        assert_eq!(normalize("someone\u{2019}s"), "someone's");
    }

    #[test]
    fn head_and_tail_survive_truncation() {
        let text = format!(
            "{}{}{}",
            "a".repeat(HEAD_BYTES),
            "b".repeat(100_000),
            "c".repeat(TAIL_BYTES)
        );
        let (kept, truncated) = truncate_head_tail(&text);
        assert!(truncated);
        assert!(kept.starts_with('a') && kept.ends_with('c'));
        assert!(!kept.contains('b'));
        let (short, truncated) = truncate_head_tail("short");
        assert_eq!((short.as_str(), truncated), ("short", false));
        // Multi-byte characters at the cut points stay whole.
        let wide = "汉".repeat(40_000);
        let (kept, _) = truncate_head_tail(&wide);
        assert!(kept.chars().all(|c| c == '汉' || c == '\n'));
    }
}
