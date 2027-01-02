// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether a quote closed a string, and where the scan goes on when it did not.
//!
//! An apostrophe that is not doubled (`'Bob's.ifc'` where 10303-21 needs
//! `'Bob''s.ifc'`) looks like a closing quote. Taken for one, it inverts what
//! counts as inside a string for everything behind it: in the HEADER that hid
//! `DATA;` and with it every record, and in DATA it merged records with nothing
//! reported. A parameter is followed by `,` or `)`, so a quote before anything
//! else closed none. `ifc_lite_core` judges a record's quotes the same way.
//!
//! In the HEADER such a quote is text of its string, which reads on, at most to
//! the start of DATA. In DATA the record that holds it is refused and counted
//! as truncated, and the scan goes on at the next `#id =` that begins a line or
//! follows a `;`.
//!
//! The count is of refusals, not of lost records. In `'Smiths'',` the apostrophe
//! and the closing quote read as a doubled quote, so the string runs on to the
//! next quote in the file. Only there is it refused, and every record up to and
//! including the one with that quote is lost for a count of one.
//!
//! The judgement can span pushes, so it is a state. Each byte is still read
//! once: the scan never goes back.

use super::core::UnboundedStreamScannerCore;
use super::header::Phase;
use super::wire::ChunkOutput;
use ifc_lite_core::parser::is_step_space;

#[derive(Clone, Copy, Default, PartialEq)]
pub(super) enum AfterQuote {
    /// No quote is being judged.
    #[default]
    Settled,
    /// Directly after a quote.
    Quote,
    /// After a quote and line breaks only. Another quote here is the second
    /// half of a `''` that a writer wrapped.
    Breaks,
    /// After a quote and trivia, at the start of a line.
    Line,
    /// After a quote and other trivia.
    Trivia,
    /// Looking for the next declaration, not where one can begin.
    Hunt,
    /// Looking for it at the start of a line or after a `;`.
    Anchor,
    /// In the digits of a possible one.
    Id,
    /// After its digits.
    Equals,
    /// After a `/` there, in a comment there, and after a `*` in that comment.
    Slash,
    Comment,
    Star,
}

impl UnboundedStreamScannerCore {
    /// Start judging the quote before `next`, unless `next` settles it. Outside
    /// a record only a parenthesised string is a parameter: an edition 3 anchor
    /// is `<name>='text';`.
    #[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    pub(super) fn judge_quote(&mut self, next: u8) {
        if !matches!(next, b',' | b')') && (self.rec_active || self.section.in_parens()) {
            self.after_quote = AfterQuote::Quote;
            self.section.expect_data(false);
        }
    }

    /// Take the byte at `i` while `after_quote` is not settled. Returns where
    /// the scan goes on.
    #[cold]
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn step_after_quote(&mut self, chunk: &[u8], i: usize, base_off: u64, out: &mut ChunkOutput) -> usize {
        use AfterQuote::*;
        let b = chunk[i];
        let state = self.after_quote;
        if !matches!(state, Quote | Breaks | Line | Trivia) {
            return self.hunt_declaration(chunk, i, base_off);
        }
        if std::mem::take(&mut self.pending_slash) {
            if b == b'*' {
                self.in_comment = true;
                self.after_quote = Trivia;
                return i + 1;
            }
            // The `/` is text, so the marker does not begin a line here.
            self.section.expect_data(false);
        } else if b == b'/' {
            self.pending_slash = true;
            return i + 1;
        } else if is_step_space(b) {
            self.after_quote = match (state, b) {
                (Quote | Breaks, b'\n' | b'\r') => Breaks,
                (_, b'\n' | b'\r') | (Breaks | Line, b' ' | b'\t') => Line,
                _ => Trivia,
            };
            if self.rec_active { self.append_body_byte(b); }
            // The text of a HEADER string may begin with this line break.
            else if matches!(b, b'\n' | b'\r') { self.section.expect_data(true); }
            return i + 1;
        } else if matches!(b, b',' | b')') || (b == b'\'' && state == Breaks) {
            self.after_quote = Settled;
            return i;
        }
        if self.rec_active {
            self.refuse_record(if matches!(state, Breaks | Line) { Anchor } else { Hunt }, out);
        } else {
            self.after_quote = Settled;
            self.in_quote = true;
        }
        i
    }

    /// Give up the current record at a quote that cannot stand where it does.
    #[cold]
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn refuse_record(&mut self, hunt: AfterQuote, out: &mut ChunkOutput) {
        self.rec_active = false;
        self.section.reset();
        self.after_quote = hunt;
        out.truncated_record_count += 1;
    }

    /// Read on to the next declaration, or past the `ENDSEC;` that ends DATA.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn hunt_declaration(&mut self, chunk: &[u8], mut i: usize, base_off: u64) -> usize {
        use AfterQuote::*;
        while i < chunk.len() {
            let b = chunk[i];
            let at = base_off + i as u64;
            i += 1;
            let next = match (self.after_quote, b) {
                (Slash, b'*') => Some(Comment),
                (Comment | Star, b'*') => Some(Star),
                (Star, b'/') => Some(Equals),
                (Comment | Star, _) => Some(Comment),
                (Anchor, b'#') => { self.begin_record(at); Some(Id) }
                (Id, b'0'..=b'9') => { self.push_id_digit(b); Some(Id) }
                (Id | Equals, b' ' | b'\t') if self.rec_id_has_digits => Some(Equals),
                (Id | Equals, b'/') if self.rec_id_has_digits => Some(Slash),
                (Id | Equals, b'=') if self.rec_id_has_digits => {
                    self.section.reset();
                    self.rec_active = true;
                    self.rec_phase = Phase::Type;
                    self.after_quote = Settled;
                    return i;
                }
                _ => None,
            };
            if let Some(next) = next { self.after_quote = next; continue; }
            // Text of the refused record can hold any paren or word, so only
            // what begins a line or follows a `;` is judged as a keyword.
            self.section.feed_byte(b, &mut self.in_data);
            if !self.in_data { self.after_quote = Settled; return i; }
            self.after_quote = match b {
                b'\n' | b'\r' => { self.section.reset(); Anchor }
                b';' => Anchor,
                b' ' | b'\t' if self.after_quote == Anchor => Anchor,
                _ => Hunt,
            };
        }
        i
    }
}
