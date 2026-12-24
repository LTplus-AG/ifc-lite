// SPDX-License-Identifier: MPL-2.0
//! The bytes of one run of the file (all vertices, or all indices), in blocks.
//!
//! The file's length is known only at the end, so the bytes wait. In blocks
//! they never move when more arrive, and each block goes back as soon as it is
//! written: there is no second copy of the geometry at any time.

use std::io::{self, Write};

/// Native: from this size on every allocator maps a block on its own. Pages
/// count once they are written, and freeing the block returns them.
#[cfg(not(target_arch = "wasm32"))]
const BLOCK: usize = 32 << 20;
/// WebAssembly memory counts what is reserved and never shrinks.
#[cfg(target_arch = "wasm32")]
const BLOCK: usize = 1 << 20;

#[derive(Default)]
pub(super) struct Blocks {
    blocks: Vec<Vec<u8>>,
    len: u64,
    /// Only the length is wanted.
    count_only: bool,
}

impl Blocks {
    pub(super) fn counting() -> Self {
        Self { count_only: true, ..Self::default() }
    }

    pub(super) fn len(&self) -> u64 {
        self.len
    }

    /// Append `bytes`; returns where they start in the run.
    pub(super) fn push(&mut self, mut bytes: &[u8]) -> u64 {
        let start = self.len;
        self.len += bytes.len() as u64;
        while !self.count_only && !bytes.is_empty() {
            let room = self.blocks.last().map_or(0, |b| BLOCK - b.len());
            if room == 0 {
                self.blocks.push(Vec::with_capacity(BLOCK));
                continue;
            }
            let (now, later) = bytes.split_at(room.min(bytes.len()));
            if let Some(last) = self.blocks.last_mut() {
                last.extend_from_slice(now);
            }
            bytes = later;
        }
        start
    }

    /// Write the run, giving each block back once it is out.
    pub(super) fn write(self, out: &mut impl Write) -> io::Result<()> {
        self.blocks.into_iter().try_for_each(|block| out.write_all(&block))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bytes_come_out_as_they_went_in_across_blocks() {
        let mut run = Blocks::default();
        let big: Vec<u8> = (0..BLOCK + 5).map(|i| (i % 251) as u8).collect();
        assert_eq!((run.push(&[7, 8, 9]), run.push(&big), run.push(&[1])), (0, 3, BLOCK as u64 + 8));
        assert_eq!((run.blocks.len(), run.len()), (2, BLOCK as u64 + 9));
        let mut out = Vec::new();
        run.write(&mut out).unwrap();
        assert!(out[..3] == [7, 8, 9] && out[3..BLOCK + 8] == big[..] && out[BLOCK + 8..] == [1]);
    }

    #[test]
    fn counting_keeps_nothing() {
        let mut run = Blocks::counting();
        assert_eq!((run.push(&[1; 10]), run.push(&[2; 4]), run.len()), (0, 10, 14));
        assert!(run.blocks.is_empty());
    }
}
