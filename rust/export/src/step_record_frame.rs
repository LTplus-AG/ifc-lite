// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a `#id=TYPE(args);` record's parts sit in its text: the one reader
//! every STEP writer in this crate frames a record with before it edits one
//! (#7682, EXPORT-STEP-1).
//!
//! ISO 10303-21 allows trivia (whitespace, including vertical tab and form
//! feed, and `/* ... */` comments) wherever whitespace may go, so
//! `#5=IFCWALL(...) ;` and `#5=IFCWALL(...) /* c */;` are records like any
//! other. The writers used to find the frame each their own way, and the ones
//! that looked for a literal `");"` read those records as no record at all:
//! every named, positional and retype edit on them was dropped and nothing
//! counted it, while a sibling reader in the same pass edited the same line
//! fine. Trivia is read by core's rule ([`skip_step_trivia`]), the one the scanner that found the record uses.
//!
//! The TypeScript twin is `packages/export/src/step-record-frame.ts`; the two
//! are changed together and pinned by the shared parity vectors in
//! `tests/fixtures/step_record_frame_vectors.json`.
//!
//! A forward scan finds the frame; a malformed string falls back to a backward
//! anchor (see [`backward_frame`]).

use ifc_lite_core::parser::{is_step_space, skip_step_comment, skip_step_trivia};
use ifc_lite_core::step_encoding::step_string_literal_end;

/// `#id=TYPE(`: everything a record's head says, as byte offsets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RecordHead {
    /// The `=` after the instance name.
    pub(crate) eq: usize,
    /// The type keyword, `type_start..type_end`.
    pub(crate) type_start: usize,
    pub(crate) type_end: usize,
    /// The `(` that opens the argument list.
    pub(crate) open: usize,
}

/// A whole record: its head, the `)` that closes the argument list, and the
/// `;` that ends the record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RecordFrame {
    pub(crate) head: RecordHead,
    pub(crate) close: usize,
    pub(crate) semi: usize,
}

impl RecordHead {
    /// The type keyword as written.
    pub(crate) fn type_name<'t>(&self, text: &'t str) -> &'t str {
        &text[self.type_start..self.type_end]
    }
}

impl RecordFrame {
    /// The text between the argument list's parentheses.
    pub(crate) fn args<'t>(&self, text: &'t str) -> &'t str {
        &text[self.head.open + 1..self.close]
    }

    /// `text` with its argument list replaced, every other byte kept.
    pub(crate) fn with_args(&self, text: &str, args: &str) -> String {
        format!("{}{args}{}", &text[..=self.head.open], &text[self.close..])
    }
}

fn record_eq_from(b: &[u8], from: usize) -> Option<usize> {
    let mut i = skip_step_trivia(b, from)?;
    if b.get(i) != Some(&b'#') {
        return None;
    }
    i += 1;
    let digits = i;
    while b.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    if i == digits {
        return None;
    }
    let eq = skip_step_trivia(b, i)?;
    (b.get(eq) == Some(&b'=')).then_some(eq)
}

fn is_type_lead_byte(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'!' || b >= 0x80
}

fn is_type_token_byte(b: u8) -> bool {
    !is_step_space(b) && !matches!(b, b'(' | b')' | b'\'' | b',' | b';' | b'=')
}

struct BoundedTrivia<'a> {
    body: &'a [u8],
    cache_from: usize,
    cache_closer: Option<usize>,
}

impl<'a> BoundedTrivia<'a> {
    fn new(body: &'a [u8]) -> Self {
        Self { body, cache_from: body.len(), cache_closer: None }
    }

    fn skip_comment(&mut self, from: usize) -> Option<usize> {
        let search = from + 2;
        let end = if search >= self.cache_from && self.cache_closer.is_none_or(|c| search <= c) {
            self.cache_closer
        } else {
            let hit = skip_step_comment(self.body, from).map(|next| next - 2);
            self.cache_from = search;
            self.cache_closer = hit;
            hit
        };
        end.map(|hit| hit + 2)
    }

    fn skip_trivia(&mut self, from: usize) -> Option<usize> {
        let mut p = from;
        loop {
            while self.body.get(p).is_some_and(|&c| is_step_space(c)) {
                p += 1;
            }
            if self.body.get(p) != Some(&b'/') || self.body.get(p + 1) != Some(&b'*') {
                return Some(p);
            }
            p = self.skip_comment(p)?;
        }
    }

    fn has_record_boundary_at(&mut self, from: usize) -> bool {
        let Some(mut p) = self.skip_trivia(from) else {
            return false;
        };
        if self.body.get(p) != Some(&b'#') {
            return false;
        }
        p += 1;
        let digits = p;
        while self.body.get(p).is_some_and(u8::is_ascii_digit) {
            p += 1;
        }
        if p == digits {
            return false;
        }
        let Some(eq) = self.skip_trivia(p) else {
            return false;
        };
        if self.body.get(eq) != Some(&b'=') {
            return false;
        }
        let Some(after_eq) = self.skip_trivia(eq + 1) else {
            return false;
        };
        let Some(&lead) = self.body.get(after_eq) else {
            return false;
        };
        if lead == b'(' {
            return true;
        }
        if !is_type_lead_byte(lead) {
            return false;
        }
        let mut kw = after_eq + 1;
        while let Some(&c) = self.body.get(kw) {
            if !is_type_token_byte(c) || (c == b'/' && self.body.get(kw + 1) == Some(&b'*')) {
                break;
            }
            kw += 1;
        }
        self.skip_trivia(kw)
            .is_some_and(|open| self.body.get(open) == Some(&b'('))
    }
}

/// Whether `b[start..close]` contains `;` + trivia + `#digits` + trivia + `=` +
/// trivia + record head (`TYPE (` or complex `(`). Clean literals and comments
/// are skipped only until the first unclosed comment, unclean literal, or
/// apostrophe not following `,` or `(` (modulo trivia, or a wrapped literal
/// continuation); from that point onward the scan switches to raw and treats
/// every boundary as real.
fn has_embedded_record_boundary(b: &[u8], start: usize, close: usize) -> bool {
    let mut trivia = BoundedTrivia::new(&b[..close]);
    let mut i = start;
    let mut after_delim = true;
    while i < close {
        let c = b[i];
        if is_step_space(c) {
            i += 1;
        } else if c == b'/' && i + 1 < close && b[i + 1] == b'*' {
            let Some(end) = trivia.skip_comment(i) else {
                i += 1;
                break;
            };
            i = end;
        } else if c == b'\'' {
            if after_delim {
                if let Some(end) = step_string_literal_end(b, i) {
                    if end <= close && literal_closed_cleanly(b, end) == Some(true) {
                        i = end;
                        let mut wrap = end;
                        while wrap < close && matches!(b[wrap], b'\n' | b'\r') {
                            wrap += 1;
                        }
                        after_delim = wrap > end && wrap < close && b[wrap] == b'\'';
                        continue;
                    }
                }
            }
            i += 1;
            break;
        } else if c == b';' {
            if trivia.has_record_boundary_at(i + 1) {
                return true;
            }
            after_delim = false;
            i += 1;
        } else {
            after_delim = matches!(c, b',' | b'(');
            i += 1;
        }
    }
    while i < close {
        if b[i] == b';' && trivia.has_record_boundary_at(i + 1) {
            return true;
        }
        i += 1;
    }
    false
}

/// `#digits TRIVIA =`: the line declares an entity instance, whatever follows
/// the `=`. Core's scanner indexes records [`record_head`] does not read (a
/// complex instance `#N=(IFCA(..)IFCB(..));`, a non-ASCII byte after the `=`
/// or before the `(`), so a line that opens like this and has no frame is an
/// UNREADABLE record, never "no record": an edit queued for it is reported,
/// not passed over (#7682 review). Trivia, comments included, sits before the
/// `=` exactly as the scanner reads it: `#48/* c */=(IFCA(..)IFCB(..));` is a
/// record.
pub(crate) fn opens_record(text: &str) -> bool {
    record_eq_from(text.as_bytes(), 0).is_some()
}

fn is_keyword_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// The record's head, or `None` when `text` does not open as
/// `#digits = KEYWORD (`, trivia allowed around the `=` and before the `(`.
pub(crate) fn record_head(text: &str) -> Option<RecordHead> {
    let b = text.as_bytes();
    let eq = record_eq_from(b, 0)?;
    let type_start = skip_step_trivia(b, eq + 1)?;
    let mut type_end = type_start;
    while b.get(type_end).is_some_and(|&c| is_keyword_byte(c)) {
        type_end += 1;
    }
    if type_end == type_start {
        return None;
    }
    let open = skip_step_trivia(b, type_end)?;
    (b.get(open) == Some(&b'(')).then_some(RecordHead { eq, type_start, type_end, open })
}

/// Whether a string literal closing at `end` is followed by a parameter
/// separator (`,` or `)` after trivia) or a wrapped doubled-quote continuation
/// per ISO 10303-21 clause 5.6. Returns `None` when trivia hits an unterminated
/// comment (not a stray apostrophe).
fn literal_closed_cleanly(b: &[u8], end: usize) -> Option<bool> {
    if matches!(b.get(end), Some(b',' | b')')) {
        return Some(true);
    }
    let mut wrap = end;
    while matches!(b.get(wrap), Some(b'\n' | b'\r')) {
        wrap += 1;
    }
    if wrap > end && b.get(wrap) == Some(&b'\'') {
        return Some(true);
    }
    let next = skip_step_trivia(b, end)?;
    Some(matches!(b.get(next), Some(b',' | b')')))
}

#[derive(Clone, Copy)]
enum Opener {
    Nearest,
    First,
}

fn comment_start(b: &[u8], end: usize, opener: Opener) -> Option<usize> {
    let body = &b[..end];
    match opener {
        Opener::Nearest => body.windows(2).rposition(|w| w == b"/*"),
        Opener::First => {
            let floor = body.windows(2).rposition(|w| w == b"*/").map_or(0, |p| p + 2);
            body[floor..].windows(2).position(|w| w == b"/*").map(|p| floor + p)
        }
    }
}

/// Walk back over trivia ending just before `k`.
fn trivia_back(b: &[u8], mut k: usize, opener: Opener) -> usize {
    loop {
        while k > 0 && is_step_space(b[k - 1]) {
            k -= 1;
        }
        if k < 4 || &b[k - 2..k] != b"*/" {
            return k;
        }
        match comment_start(b, k - 2, opener) {
            Some(start) => k = start,
            None => return k,
        }
    }
}

fn frame_with(b: &[u8], head: RecordHead, opener: Opener) -> Option<RecordFrame> {
    let semi = trivia_back(b, b.len(), opener).checked_sub(1)?;
    if b[semi] != b';' {
        return None;
    }
    let close = trivia_back(b, semi, opener).checked_sub(1)?;
    if close <= head.open || b[close] != b')' {
        return None;
    }
    let verified = skip_step_trivia(b, close + 1) == Some(semi) && skip_step_trivia(b, semi + 1) == Some(b.len());
    if !verified || has_embedded_record_boundary(b, head.open + 1, close) {
        return None;
    }
    Some(RecordFrame { head, close, semi })
}

/// The frame anchored from the end of `b`, for a string literal that cannot be
/// paired cleanly at a parameter boundary (an undoubled apostrophe) and defeats
/// the forward scan: malformed strings containing `;` keep their frame for
/// diagnostics (#7682, #13370). Checked against `skip_step_trivia`.
fn backward_frame(b: &[u8], head: RecordHead) -> Option<RecordFrame> {
    frame_with(b, head, Opener::Nearest).or_else(|| frame_with(b, head, Opener::First))
}

/// Find a closing parenthesis followed only by trivia, the terminator and trivia.
pub(crate) fn record_frame(text: &str) -> Option<RecordFrame> {
    let head = record_head(text)?;
    let b = text.as_bytes();
    let mut i = head.open + 1;
    while i < b.len() {
        match b[i] {
            // Leave malformed apostrophes to the slot reader for diagnostics (#7682).
            b'\'' => {
                let Some(end) = step_string_literal_end(b, i) else {
                    return backward_frame(b, head);
                };
                match literal_closed_cleanly(b, end) {
                    Some(true) => i = end,
                    Some(false) => return backward_frame(b, head),
                    None => return None,
                }
            }
            b'/' if b.get(i + 1) == Some(&b'*') => match skip_step_trivia(b, i) {
                Some(next) => i = next,
                None => return None,
            },
            b')' => {
                let close = i;
                let semi = skip_step_trivia(b, i + 1)?;
                if b.get(semi) == Some(&b';') {
                    return (skip_step_trivia(b, semi + 1) == Some(b.len()))
                        .then_some(RecordFrame { head, close, semi });
                }
                i = semi;
            }
            b';' => return None,
            _ => i += 1,
        }
    }
    None
}

#[cfg(test)]
#[path = "step_record_frame_tests.rs"]
mod tests;
