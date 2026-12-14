// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Linear-time embedded record-boundary scan for `step_record_frame.rs`:
//! checks whether `b[start..close]` contains a `;` followed by STEP trivia and
//! another `#digits = TYPE (` or `#digits = (` head before allowing a backward
//! frame on a record with an unclean apostrophe.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::parser::{is_step_space, skip_step_trivia};
use ifc_lite_core::step_encoding::step_string_literal_end;

#[cfg(test)]
thread_local! {
    static BOUNDARY_STEPS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
#[inline]
fn bump_boundary_steps(n: usize) {
    BOUNDARY_STEPS.with(|c| c.set(c.get() + n));
}

#[cfg(not(test))]
#[inline(always)]
fn bump_boundary_steps(_n: usize) {}

#[cfg(test)]
pub(super) fn reset_boundary_steps() {
    BOUNDARY_STEPS.with(|c| c.set(0));
}

#[cfg(test)]
pub(super) fn boundary_steps() -> usize {
    BOUNDARY_STEPS.with(|c| c.get())
}

fn is_type_lead_byte(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'!' || b >= 0x80
}

fn is_type_token_byte(b: u8) -> bool {
    !is_step_space(b) && !matches!(b, b'(' | b')' | b'\'' | b',' | b';' | b'=')
}

/// Whether a string literal closing at `end` is followed by a parameter
/// separator (`,` or `)` after trivia) or a wrapped doubled-quote continuation
/// per ISO 10303-21 clause 5.6. Returns `None` when trivia hits an unterminated
/// comment (not a stray apostrophe).
pub(super) fn literal_closed_cleanly(b: &[u8], end: usize) -> Option<bool> {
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

struct BoundedTrivia<'a> {
    body: &'a [u8],
    closers: Vec<usize>,
    closer_scanned: usize,
    outer_idx: usize,
    trivia_memo: HashMap<usize, Option<usize>>,
    failed_heads: HashSet<usize>,
    failed_eq: HashSet<usize>,
    /// Kept strictly separate from `failed_heads` so a `#id=...` head landed on after `=` stays matchable after `;`.
    failed_after_eq: HashSet<usize>,
}

impl<'a> BoundedTrivia<'a> {
    fn new(body: &'a [u8], start: usize) -> Self {
        Self {
            body,
            closers: Vec::new(),
            closer_scanned: start,
            outer_idx: 0,
            trivia_memo: HashMap::new(),
            failed_heads: HashSet::new(),
            failed_eq: HashSet::new(),
            failed_after_eq: HashSet::new(),
        }
    }

    fn ensure_closer(&mut self, search: usize) -> bool {
        while self.closer_scanned < self.body.len()
            && self.closers.last().is_none_or(|&c| c < search)
        {
            let tail = &self.body[self.closer_scanned..];
            let hit = tail.windows(2).position(|w| w == b"*/");
            bump_boundary_steps(hit.map_or(tail.len(), |off| off + 2));
            match hit {
                Some(off) => {
                    let abs = self.closer_scanned + off;
                    self.closers.push(abs);
                    self.closer_scanned = abs + 2;
                }
                None => {
                    self.closer_scanned = self.body.len();
                    break;
                }
            }
        }
        self.closers.last().is_some_and(|&c| c >= search)
    }

    fn find_closer_idx(&mut self, search: usize, hint_idx: Option<usize>) -> Option<usize> {
        if !self.ensure_closer(search) {
            return None;
        }
        if let Some(hint) = hint_idx.filter(|&h| {
            h < self.closers.len() && (h == 0 || self.closers[h - 1] < search)
        }) {
            let mut idx = hint;
            while idx < self.closers.len() && self.closers[idx] < search {
                bump_boundary_steps(1);
                idx += 1;
            }
            return (idx < self.closers.len()).then_some(idx);
        }
        let idx = self.closers.partition_point(|&c| c < search);
        (idx < self.closers.len()).then_some(idx)
    }

    fn skip_comment(&mut self, from: usize) -> Option<usize> {
        let idx = self.find_closer_idx(from + 2, Some(self.outer_idx))?;
        self.outer_idx = idx;
        Some(self.closers[idx] + 2)
    }

    fn skip_trivia(&mut self, from: usize, monotonic: bool) -> Option<usize> {
        if let Some(&cached) = self.trivia_memo.get(&from) {
            bump_boundary_steps(1);
            return cached;
        }
        let mut p = from;
        let mut idx: Option<usize> = None;
        let mut trail: Vec<usize> = Vec::new();
        let result = loop {
            bump_boundary_steps(1);
            while self.body.get(p).is_some_and(|&c| is_step_space(c)) {
                bump_boundary_steps(1);
                p += 1;
            }
            if let Some(&cached) = self.trivia_memo.get(&p) {
                break cached;
            }
            if self.body.get(p) != Some(&b'/') || self.body.get(p + 1) != Some(&b'*') {
                break Some(p);
            }
            trail.push(p);
            let hint = match idx {
                Some(i) => Some(i + 1),
                None if monotonic => Some(self.outer_idx),
                None => None,
            };
            let Some(next_idx) = self.find_closer_idx(p + 2, hint) else {
                break None;
            };
            if idx.is_none() && monotonic {
                self.outer_idx = next_idx;
            }
            idx = Some(next_idx);
            p = self.closers[next_idx] + 2;
            if let Some(&cached_after) = self.trivia_memo.get(&p) {
                break cached_after;
            }
            trail.push(p);
        };
        for node in trail {
            self.trivia_memo.insert(node, result);
        }
        result
    }

    fn is_head_at(&mut self, p0: usize) -> bool {
        if self.body.get(p0) != Some(&b'#') {
            return false;
        }
        let mut p = p0 + 1;
        let digits = p;
        while self.body.get(p).is_some_and(u8::is_ascii_digit) {
            bump_boundary_steps(1);
            p += 1;
        }
        if p == digits {
            return false;
        }
        let Some(eq) = self.skip_trivia(p, false) else {
            return false;
        };
        if self.body.get(eq) != Some(&b'=') || self.failed_eq.contains(&eq) {
            return false;
        }
        if let Some((after_eq, &lead)) = self
            .skip_trivia(eq + 1, false)
            .and_then(|after_eq| self.body.get(after_eq).map(|lead| (after_eq, lead)))
        {
            if lead == b'(' {
                return true;
            }
            if !self.failed_after_eq.contains(&after_eq) {
                if is_type_lead_byte(lead) {
                    let mut kw = after_eq + 1;
                    while let Some(&c) = self.body.get(kw) {
                        bump_boundary_steps(1);
                        if !is_type_token_byte(c)
                            || (c == b'/' && self.body.get(kw + 1) == Some(&b'*'))
                        {
                            break;
                        }
                        kw += 1;
                    }
                    if self
                        .skip_trivia(kw, false)
                        .is_some_and(|open| self.body.get(open) == Some(&b'('))
                    {
                        return true;
                    }
                }
                self.failed_after_eq.insert(after_eq);
            }
        }
        self.failed_eq.insert(eq);
        false
    }

    fn has_record_boundary_at(&mut self, from: usize) -> bool {
        let Some(p) = self.skip_trivia(from, true) else {
            return false;
        };
        if p >= self.body.len() || self.failed_heads.contains(&p) {
            return false;
        }
        if self.is_head_at(p) {
            return true;
        }
        self.failed_heads.insert(p);
        false
    }
}

/// Whether `b[start..close]` contains `;` + trivia + `#digits` + trivia + `=` +
/// trivia + record head (`TYPE (` or complex `(`). Clean literals and comments
/// are skipped only until the first unclosed comment, unclean literal, or
/// apostrophe not following `,` or `(` (modulo trivia, or a wrapped literal
/// continuation); from that point onward the scan switches to raw and treats
/// every boundary as real.
pub(super) fn has_embedded_record_boundary(b: &[u8], start: usize, close: usize) -> bool {
    let mut trivia = BoundedTrivia::new(&b[..close], start);
    let mut i = start;
    let mut after_delim = true;
    while i < close {
        bump_boundary_steps(1);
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
        bump_boundary_steps(1);
        if b[i] == b';' && trivia.has_record_boundary_at(i + 1) {
            return true;
        }
        i += 1;
    }
    false
}
