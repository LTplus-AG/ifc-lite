// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The record scan, read one byte at a time: no block, no mask, no SIMD.
//!
//! `EntityScanner` answers "which of these bytes comes next" with vector
//! compares. This file states the same rules the slow way, so a wrong mask, a
//! wrong block edge or a skipped byte shows as a different record, order or
//! refusal. It is test code only: it is quadratic where that keeps it plain.

#![allow(dead_code)]

/// Everything a scan reports, in file order.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Scan {
    /// `(id, keyword as written, start, end)`.
    pub records: Vec<(u32, String, usize, usize)>,
    /// Start of every record refused for an id above `u32::MAX`.
    pub oversized: Vec<usize>,
    /// Start of every record dropped for having no end of its own.
    pub malformed: Vec<usize>,
}

fn is_space(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c)
}

fn at(bytes: &[u8], i: usize) -> Option<u8> {
    bytes.get(i).copied()
}

/// The next byte of `set` at or after `from`.
fn find(bytes: &[u8], from: usize, set: &[u8]) -> Option<usize> {
    (from..bytes.len()).find(|&i| set.contains(&bytes[i]))
}

fn comment_opens(bytes: &[u8], i: usize) -> bool {
    at(bytes, i) == Some(b'/') && at(bytes, i + 1) == Some(b'*')
}

/// Just past the `*/` of the comment opening at `i`.
fn comment_end(bytes: &[u8], i: usize) -> Option<usize> {
    (i + 2..bytes.len()).find(|&p| bytes[p] == b'*' && at(bytes, p + 1) == Some(b'/')).map(|p| p + 2)
}

fn skip_trivia(bytes: &[u8], mut i: usize) -> Option<usize> {
    loop {
        if at(bytes, i).is_some_and(is_space) {
            i += 1;
        } else if comment_opens(bytes, i) {
            i = comment_end(bytes, i)?;
        } else {
            return Some(i);
        }
    }
}

enum Literal {
    Closes(usize),
    Stray(usize),
    Unreadable,
}

/// Where the string opening at `open` ends (`''`, `\S\'`, and the rule that a
/// closing quote is followed by `,` or `)`).
fn literal(bytes: &[u8], open: usize) -> Literal {
    let mut p = open + 1;
    let quote = loop {
        let Some(q) = find(bytes, p, b"'") else {
            return Literal::Unreadable;
        };
        if q >= 3 && &bytes[q - 3..q] == br"\S\" {
            p = q + 1;
        } else if at(bytes, q + 1) == Some(b'\'') {
            p = q + 2;
        } else {
            break q;
        }
    };
    let mut wrap = quote + 1;
    while matches!(at(bytes, wrap), Some(b'\r' | b'\n')) {
        wrap += 1;
    }
    if wrap > quote + 1 && at(bytes, wrap) == Some(b'\'') {
        return Literal::Closes(quote + 1);
    }
    match skip_trivia(bytes, quote + 1) {
        None => Literal::Unreadable,
        Some(next) if matches!(at(bytes, next), Some(b',' | b')')) => Literal::Closes(quote + 1),
        Some(_) => Literal::Stray(quote),
    }
}

enum End {
    At(usize),
    Stray(usize),
    None,
}

/// The `;` ending the record whose body starts at `from`.
fn record_end(bytes: &[u8], from: usize) -> End {
    let mut last_is_paren = false;
    let mut p = from;
    while let Some(b) = at(bytes, p) {
        match b {
            b';' => return if last_is_paren { End::At(p) } else { End::None },
            b'=' => return End::None,
            b'\'' => {
                match literal(bytes, p) {
                    Literal::Closes(past) => p = past,
                    Literal::Stray(quote) => return End::Stray(quote),
                    Literal::Unreadable => return End::None,
                }
                last_is_paren = false;
            }
            b'/' if comment_opens(bytes, p) => match comment_end(bytes, p) {
                Some(past) => p = past,
                None => return End::None,
            },
            _ => {
                if !is_space(b) {
                    last_is_paren = b == b')';
                }
                p += 1;
            }
        }
    }
    End::None
}

/// Where a scan resumes after a record without an end: past its balancing
/// `)`, else past its `#`; `None` when nothing after it can be read.
fn resume(bytes: &[u8], start: usize, body: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut p = body;
    while let Some(b) = at(bytes, p) {
        match b {
            b'\'' => match literal(bytes, p) {
                Literal::Closes(past) => p = past,
                Literal::Stray(_) => return Some(start + 1),
                Literal::Unreadable => return None,
            },
            b'/' if comment_opens(bytes, p) => p = comment_end(bytes, p)?,
            b'=' => return Some(start + 1),
            b'(' => {
                depth += 1;
                p += 1;
            }
            b')' if depth == 0 => return Some(start + 1),
            b')' => {
                depth -= 1;
                p += 1;
                if depth == 0 {
                    return Some(p);
                }
            }
            _ => p += 1,
        }
    }
    Some(start + 1)
}

fn digits(bytes: &[u8], from: usize) -> usize {
    (from..bytes.len()).take_while(|&i| bytes[i].is_ascii_digit()).count()
}

/// The next declaration that begins a line or follows a `;`.
fn resync(bytes: &[u8], from: usize) -> usize {
    let mut p = from;
    while let Some(anchor) = find(bytes, p, b"\n\r;") {
        p = anchor + 1;
        let mut q = p;
        while matches!(at(bytes, q), Some(b' ' | b'\t'))
            || (bytes[anchor] == b';' && matches!(at(bytes, q), Some(b'\n' | b'\r')))
        {
            q += 1;
        }
        if at(bytes, q) == Some(b'#') {
            let n = digits(bytes, q + 1);
            let mut d = q + 1 + n;
            while matches!(at(bytes, d), Some(b' ' | b'\t')) {
                d += 1;
            }
            if n > 0 && at(bytes, d) == Some(b'=') {
                return q;
            }
        }
    }
    bytes.len()
}

/// The next `#<digits> = <keyword or paren>`: its `#`, digit end and `=`.
fn declaration(bytes: &[u8], mut p: usize, malformed: &mut Vec<usize>) -> Option<(usize, usize, usize)> {
    loop {
        let hit = find(bytes, p, b"#/")?;
        if bytes[hit] == b'/' {
            if comment_opens(bytes, hit) {
                let Some(past) = comment_end(bytes, hit) else {
                    note(malformed, hit);
                    return None;
                };
                p = past;
            } else {
                p = hit + 1;
            }
            continue;
        }
        let digit_end = hit + 1 + digits(bytes, hit + 1);
        p = digit_end;
        if digit_end == hit + 1 {
            continue;
        }
        let Some(eq) = skip_trivia(bytes, digit_end).filter(|&e| at(bytes, e) == Some(b'=')) else {
            continue;
        };
        let Some(first) = skip_trivia(bytes, eq + 1).and_then(|k| at(bytes, k)) else {
            continue;
        };
        if first.is_ascii_alphabetic() || matches!(first, b'!' | b'(' | 0x80..) {
            return Some((hit, digit_end, eq));
        }
    }
}

fn note(malformed: &mut Vec<usize>, at: usize) {
    if malformed.last() != Some(&at) {
        malformed.push(at);
    }
}

fn keyword(bytes: &[u8], eq: usize, end: usize) -> String {
    let start = skip_trivia(&bytes[..end], eq + 1).unwrap_or(end);
    let stop = (start..end)
        .find(|&i| bytes[i] == b'(' || is_space(bytes[i]) || comment_opens(bytes, i))
        .unwrap_or(end);
    std::str::from_utf8(&bytes[start..stop]).unwrap_or("UNKNOWN").to_string()
}

/// Scan `bytes` from offset `from` to the end.
pub fn scan(bytes: &[u8], from: usize) -> Scan {
    let mut out = Scan::default();
    let mut p = from;
    while let Some((start, digit_end, eq)) = declaration(bytes, p, &mut out.malformed) {
        let end = match record_end(bytes, eq + 1) {
            End::At(semicolon) => semicolon + 1,
            End::Stray(quote) => {
                note(&mut out.malformed, start);
                p = resync(bytes, quote + 1);
                continue;
            }
            End::None => {
                note(&mut out.malformed, start);
                match resume(bytes, start, eq + 1) {
                    Some(next) => p = next,
                    None => break,
                }
                continue;
            }
        };
        p = end;
        // Decimal text, so a value of any length compares without overflow.
        let name = std::str::from_utf8(&bytes[start + 1..digit_end]).unwrap();
        match name.trim_start_matches('0') {
            "" => out.records.push((0, keyword(bytes, eq, end), start, end)),
            text => match text.parse::<u32>() {
                Ok(id) => out.records.push((id, keyword(bytes, eq, end), start, end)),
                Err(_) => out.oversized.push(start),
            },
        }
    }
    out
}
