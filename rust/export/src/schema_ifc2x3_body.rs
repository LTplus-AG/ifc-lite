// SPDX-License-Identifier: MPL-2.0
//! DATA section assembly for IFC2X3 output and conversions that need file-wide references.

use std::borrow::Cow;
use std::collections::HashSet;
use std::io::{self, Write};

use crate::schema_ifc2x3_placements::{place_found, users, Users};
use crate::schema_ifc2x3_records::{scanner_for, text_of};
use crate::schema_unrooted_upgrade::Upgrade;
use ifc_lite_core::parser::header::MAX_HEADER_BYTES;

/// Holds DATA for IFC2X3 placements or a conversion that rewrites the emitted records. Other exports stream directly.
pub(crate) struct Body<'w> {
    out: &'w mut dyn Write,
    held: Option<Held>,
    ifc2x3: bool,
    prune_upgrade: Option<Upgrade>,
    omitted: HashSet<u32>,
    assignment_target: Option<&'static str>,
}

pub(crate) type DeferredBody<'a> = dyn FnMut(&str) -> io::Result<Option<(String, isize)>> + 'a;
type BodyHeader<'a> = dyn FnMut(&mut dyn Write, &HashSet<u32>) -> io::Result<()> + 'a;

/// The size a held chunk reaches before it is cut after its last record; the
/// first is cut no earlier than [`MAX_HEADER_BYTES`]. Tests cut every few
/// records after that.
#[cfg(not(test))]
const CHUNK: usize = 64 << 20;
#[cfg(test)]
const CHUNK: usize = 64;

/// How far `open` may run past an unfinished or malformed record, or with no
/// record at all, before the cuts stop. A chunk, but never so little that a
/// writer's ordinary record, written in pieces, stops them in tests.
const STUCK: usize = if CHUNK > 4096 { CHUNK } else { 4096 };

/// The held section, for an IFC2X3 output in chunks each cut right after a
/// record's `;`, so that a section nothing rewrites is written out a chunk at
/// a time and never held twice. A cut comes only after records the scanner
/// read before any malformed one, which it reads the same with or without the
/// rest, and the scan of the whole section is at that point where the next
/// chunk's starts. A section with a malformed record, a record longer than a
/// chunk, or a run the scanner reads no record in, is held whole from there
/// on; one with a `DATA` marker the scanner skips to in its header window is
/// not cut at all. A rewrite of the whole section joins the chunks first.
struct Held {
    cut: Vec<Vec<u8>>,
    open: Vec<u8>,
    /// The length at which `open` is next scanned for a cut; `usize::MAX` once
    /// the cuts stop.
    threshold: usize,
}

impl Held {
    fn new(cuts: bool) -> Self {
        Held { cut: Vec::new(), open: Vec::new(), threshold: if cuts { CHUNK.max(MAX_HEADER_BYTES) } else { usize::MAX } }
    }

    fn push(&mut self, buf: &[u8]) {
        self.open.extend_from_slice(buf);
        if self.open.len() >= self.threshold {
            self.cut_after_last_record();
        }
    }

    fn cut_after_last_record(&mut self) {
        let first = self.cut.is_empty();
        // A `DATA` marker in the header window starts the first scan past it,
        // and how far depends on whether the whole section is read one char
        // per byte, which the bytes still to come decide. With none, the scan
        // starts at 0 either way: the window read one char per byte is a
        // prefix of this one. With one, the section stays in `open`.
        let mut scanner = scanner_for(&self.open, first);
        if first && scanner.position() > 0 {
            self.threshold = usize::MAX;
            return;
        }
        let mut end = 0;
        while let Some((_, _, _, record_end)) = scanner.next_entity() {
            // The record `open` ends inside reads as malformed, and the scanner
            // hunts on from inside it, where text in a string can read as a
            // record. Only what it read before its first malformed record is
            // read as the whole section reads it.
            if scanner.malformed_record_starts().first().is_some_and(|&bad| record_end > bad) {
                break;
            }
            end = record_end;
        }
        // The first chunk keeps the whole section's header window, so its
        // scan starts where the whole section's does.
        if end == 0 || (first && end < MAX_HEADER_BYTES) {
            // No cut yet. A record still open at the end is short: look again
            // a chunk further on. A run of [`STUCK`] past the last record read
            // holds a malformed record, one longer than any cut is worth, or
            // nothing the scanner reads as one, and every later look would
            // scan back over it, so the rest of the section stays in `open`.
            let stuck = self.open.len() - end >= STUCK;
            self.threshold = if stuck { usize::MAX } else { self.open.len() + CHUNK };
            return;
        }
        let rest = self.open.split_off(end);
        let mut chunk = std::mem::replace(&mut self.open, rest);
        chunk.shrink_to_fit();
        self.cut.push(chunk);
        self.threshold = CHUNK;
    }

    /// The whole section in one buffer, cut no more.
    fn join(&mut self) -> &mut Vec<u8> {
        if !self.cut.is_empty() {
            let mut cut = std::mem::take(&mut self.cut);
            cut.push(std::mem::take(&mut self.open));
            self.open = concat_chunks(cut);
        }
        self.threshold = usize::MAX;
        &mut self.open
    }

    fn into_chunks(mut self) -> Vec<Vec<u8>> {
        self.cut.push(self.open);
        self.cut
    }
}

/// `chunks` in one buffer, each let go once copied.
fn concat_chunks(chunks: Vec<Vec<u8>>) -> Vec<u8> {
    if chunks.len() == 1 {
        return chunks.into_iter().next().unwrap_or_default();
    }
    let mut joined = Vec::with_capacity(chunks.iter().map(Vec::len).sum());
    for chunk in chunks {
        joined.extend_from_slice(&chunk);
    }
    joined
}

impl<'w> Body<'w> {
    /// Whether the held section is no longer cut.
    #[cfg(test)]
    pub(crate) fn cuts_stopped(&self) -> bool {
        self.held.as_ref().is_some_and(|held| held.threshold == usize::MAX)
    }

    /// How many chunks have been cut off the held section.
    #[cfg(test)]
    pub(crate) fn cuts(&self) -> usize {
        self.held.as_ref().map_or(0, |held| held.cut.len())
    }

    pub(crate) fn new(out: &'w mut dyn Write, ifc2x3: bool) -> Self {
        Self::for_conversion(out, ifc2x3, false, None)
    }

    pub(crate) fn for_conversion(out: &'w mut dyn Write, ifc2x3: bool, deferred: bool, prune_upgrade: Option<Upgrade>) -> Self {
        Body { out, held: (ifc2x3 || deferred || prune_upgrade.is_some()).then(|| Held::new(ifc2x3)), ifc2x3, prune_upgrade, omitted: HashSet::new(), assignment_target: None }
    }

    /// Keep omitted IDs for the final dependency pass, even when their lines were never written.
    pub(crate) fn note_omitted(&mut self, id: u32) {
        if self.prune_upgrade.is_some() { self.omitted.insert(id); }
    }

    pub(crate) fn prune_type_assignments(&mut self, target: &str, ids: HashSet<u32>) {
        if !ids.is_empty() {
            self.assignment_target = Some(crate::schema_convert::canon(target));
            self.omitted.extend(ids);
        }
    }

    pub(crate) fn finish(self) -> io::Result<isize> {
        self.finish_with_header(None, &mut |_, _| Ok(()), &mut Vec::new())
    }

    /// Apply a byte-preserving pass before adaptations that read the DATA as text.
    /// Joins the held section and stops cutting it whatever `rewrite` returns;
    /// callers gate the call on the rewrite's own guard.
    pub(crate) fn rewrite_held(&mut self, rewrite: impl FnOnce(&[u8]) -> Option<(Vec<u8>, usize)>) -> usize {
        let Some(held) = self.held.as_mut() else { return 0 };
        let held = held.join();
        let Some((rewritten, added)) = rewrite(held) else { return 0 };
        *held = rewritten;
        added
    }

    /// Adapt a held section, then write its header with the final delta before writing DATA.
    /// `deferred` is `None` when no deferred pass would rewrite the section.
    pub(crate) fn finish_with_header(
        self,
        deferred: Option<&mut DeferredBody<'_>>,
        header: &mut BodyHeader<'_>,
        warnings: &mut Vec<String>,
    ) -> io::Result<isize> {
        let Some(held) = self.held else { return Ok(0) };
        let chunks = held.into_chunks();
        // With nothing deferred or pruned, who names each placement is read
        // first: a section the placement pass leaves alone is written out a
        // chunk at a time, each let go once written, and never joined. Each
        // clause is a pass besides placements that may rewrite the section; a
        // new one adds its own.
        let mut found = None;
        if deferred.is_none() && self.prune_upgrade.is_none() && self.assignment_target.is_none() {
            let named = if self.ifc2x3 { users(&chunks) } else { Users::default() };
            if !named.has_work() {
                header(self.out, &HashSet::new())?;
                for chunk in chunks {
                    self.out.write_all(&chunk)?;
                }
                return Ok(0);
            }
            found = Some(named);
        }
        let held = concat_chunks(chunks);
        let mut nothing = |_: &str| Ok(None);
        let deferred: &mut DeferredBody<'_> = deferred.unwrap_or(&mut nothing);
        let adapt = |text: &str| -> io::Result<_> {
            let rewritten = deferred(text)?;
            let source = rewritten.as_ref().map_or(text, |(s, _)| s.as_str());
            let added = rewritten.as_ref().map_or(0, |(_, n)| *n);
            let pruned = if let Some(upgrade) = self.prune_upgrade {
                upgrade.prune(source, self.omitted)
            } else {
                self.assignment_target.and_then(|target| crate::schema_unrooted_upgrade::prune_with_issue(source, &self.omitted, target, 11500))
            };
            let (rewritten, delta, omitted) = match pruned {
                Some((body, omitted, losses)) => {
                    let delta = added - losses.len() as isize;
                    warnings.extend(losses);
                    (Some(body), delta, omitted)
                }
                None => (rewritten.map(|(body, _)| body), added, HashSet::new()),
            };
            let placed = self.ifc2x3.then(|| {
                let source = rewritten.as_deref().unwrap_or(text);
                place_found(source, found.unwrap_or_else(|| users(&[source])))
            });
            Ok(if let Some(placed) = placed.flatten() {
                let delta = delta + placed.added as isize - placed.removed as isize;
                Some((placed.body, delta, omitted))
            } else {
                rewritten.map(|body| (body, delta, omitted))
            })
        };
        // Bytes that are not UTF-8 (a source's Latin-1 name, say) are read one
        // char per byte and written back the same way; the rewrites add ASCII only.
        let adapted = {
            let text = text_of(&held);
            let widened = matches!(text, Cow::Owned(_));
            adapt(&text)?.and_then(|(body, count, omitted)| Some((written_as_read(widened, body)?, count, omitted)))
        };
        let (bytes, count, omitted) = adapted.unwrap_or_else(|| (held, 0, HashSet::new()));
        header(self.out, &omitted)?;
        self.out.write_all(&bytes)?;
        Ok(count)
    }
}

/// `body`, a pass's output, as bytes the way its input came from them: one
/// byte per char when the input was `widened`, `None` when a char does not fit
/// one.
pub(crate) fn written_as_read(widened: bool, body: String) -> Option<Vec<u8>> {
    if widened {
        body.chars().map(|c| u8::try_from(u32::from(c)).ok()).collect()
    } else {
        Some(body.into_bytes())
    }
}

impl Write for Body<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match &mut self.held {
            Some(held) => {
                held.push(buf);
                Ok(buf.len())
            }
            None => self.out.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

#[cfg(test)]
#[path = "schema_ifc2x3_body_tests.rs"]
mod tests;
