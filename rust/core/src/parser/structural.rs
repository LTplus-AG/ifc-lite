// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! "Where is the next byte that can change a record scan's state?"
//!
//! Outside a string and outside a comment only four bytes matter to the walk
//! over a record body: `'`, `;`, `=` and `/`. A record is 53 to 130 bytes on
//! average in our models, so asking for the next one with a library search
//! means several calls per record, each over a few bytes, and reads the same
//! bytes again for the next question. [`StructuralWindow`] compares a block of
//! 64 bytes once, keeps the answers as one bit per byte, and serves every
//! later question about that block from the bits.
//!
//! The answer is exactly the first byte of the set at or after `from`; what it
//! means stays with the caller (`scanner_record_end.rs`).

use super::byte_lane::{Lane, LANE};

const BLOCK: usize = 64;

/// Blocks without a hit before [`StructuralWindow::next`] hands over to
/// [`far`]. Long point lists are plain for kilobytes, and there `memchr`,
/// which picks the widest vectors the CPU has, is faster than 16-byte lanes.
const NEAR_BLOCKS: usize = 2;

/// Bytes [`far`] looks at in one go. It searches twice (three bytes, then
/// `/`), so this bounds what a record dense with `/` can make it read again.
const FAR_BYTES: usize = 1024;

/// The hits of one block of the scanned bytes. Blocks start at multiples of
/// [`BLOCK`] in the slice, and a scanner always passes the same slice.
pub(super) struct StructuralWindow {
    block: usize,
    hits: u64,
}

impl StructuralWindow {
    /// No block yet: `usize::MAX` is not a multiple of [`BLOCK`].
    pub(super) const EMPTY: Self = Self { block: usize::MAX, hits: 0 };

    /// The first `'`, `;`, `=` or `/` at or after `from`.
    #[inline(always)]
    pub(super) fn next(&mut self, bytes: &[u8], from: usize) -> Option<usize> {
        let block = from & !(BLOCK - 1);
        if block != self.block {
            if from >= bytes.len() {
                return None;
            }
            self.load(bytes, block);
        }
        let hits = self.hits & (u64::MAX << (from % BLOCK));
        if hits != 0 {
            return Some(block + hits.trailing_zeros() as usize);
        }
        self.next_block(bytes, block + BLOCK)
    }

    /// The first `'` at or after `from`: the only byte that matters inside a
    /// string, where the other three are text.
    #[inline(always)]
    pub(super) fn next_quote(&mut self, bytes: &[u8], mut from: usize) -> Option<usize> {
        loop {
            let hit = self.next(bytes, from)?;
            if bytes[hit] == b'\'' {
                return Some(hit);
            }
            from = hit + 1;
        }
    }

    #[inline]
    fn next_block(&mut self, bytes: &[u8], mut block: usize) -> Option<usize> {
        for _ in 0..NEAR_BLOCKS {
            if block >= bytes.len() {
                return None;
            }
            self.load(bytes, block);
            if self.hits != 0 {
                return Some(block + self.hits.trailing_zeros() as usize);
            }
            block += BLOCK;
        }
        far(bytes, block)
    }

    #[inline(always)]
    fn load(&mut self, bytes: &[u8], block: usize) {
        self.block = block;
        self.hits = match bytes[block..].first_chunk::<BLOCK>() {
            Some(full) => hits(full),
            None => {
                // The last block: zeros match none of the four bytes.
                let mut padded = [0u8; BLOCK];
                padded[..bytes.len() - block].copy_from_slice(&bytes[block..]);
                hits(&padded)
            }
        };
    }
}

/// One bit per byte of `block` that is `'`, `;`, `=` or `/`.
#[inline(always)]
fn hits(block: &[u8; BLOCK]) -> u64 {
    let (lanes, _) = block.as_chunks::<LANE>();
    let mut bits = 0u64;
    for (i, lane) in lanes.iter().enumerate() {
        let lane = Lane::load(lane);
        // `'` is 0x27 and `/` is 0x2F: with bit 3 set both are 0x2F, and no
        // other byte is.
        let quote_or_slash = lane.with_bits(0x08).is(b'/');
        let hit = quote_or_slash.or(lane.is(b';')).or(lane.is(b'='));
        bits |= u64::from(hit.bits()) << (i * LANE);
    }
    bits
}

/// The search over a long plain run, from a block edge on.
#[inline(never)]
fn far(bytes: &[u8], mut from: usize) -> Option<usize> {
    while from < bytes.len() {
        let run = &bytes[from..bytes.len().min(from + FAR_BYTES)];
        let hit = memchr::memchr3(b'\'', b';', b'=', run).unwrap_or(run.len());
        let hit = memchr::memchr(b'/', &run[..hit]).unwrap_or(hit);
        if hit < run.len() {
            return Some(from + hit);
        }
        from += run.len();
    }
    None
}

/// The first byte in `bytes[from..limit]` that is `(`, `/`, blank (below
/// `0x21`) or not ASCII, or `limit`. Every byte before it is printable ASCII,
/// so a type name can end only there.
#[inline(always)]
pub(super) fn plain_text_end(bytes: &[u8], from: usize, limit: usize) -> usize {
    let mut at = from;
    while let Some(lane) = bytes[at..limit].first_chunk::<LANE>() {
        let lane = Lane::load(lane);
        let stop = lane.is(b'(').or(lane.is(b'/')).or(lane.is_blank_or_non_ascii()).bits();
        if stop != 0 {
            return at + stop.trailing_zeros() as usize;
        }
        at += LANE;
    }
    let stops = |b: &u8| matches!(b, 0..=0x20 | b'(' | b'/' | 0x80..);
    at + bytes[at..limit].iter().position(stops).unwrap_or(limit - at)
}

#[cfg(test)]
#[path = "structural_tests.rs"]
mod tests;
