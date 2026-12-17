// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The streamed cache fill's buffers: written in chunks, so growing one never
//! copies what was written (a `Vec<u8>` doubles and holds both buffers for a
//! moment), and each chunk is taken from a budget the three tables share
//! before it is allocated, footers included. Past the budget a write fails,
//! and the fill is dropped (#13710).

use std::io::{self, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// The most a new chunk takes, short of a write larger than it.
const MAX_CHUNK: usize = 1 << 20;

/// What the fill's buffers may allocate together.
#[derive(Debug)]
pub(crate) struct FillBudget {
    cap: usize,
    used: AtomicUsize,
}

impl FillBudget {
    pub(crate) fn new(cap: u64) -> Arc<Self> {
        let cap = usize::try_from(cap).unwrap_or(usize::MAX);
        Arc::new(Self { cap, used: AtomicUsize::new(0) })
    }

    /// The bytes allocated so far.
    pub(crate) fn used(&self) -> usize {
        self.used.load(Ordering::Relaxed)
    }

    /// Whether a write was refused for want of budget.
    pub(crate) fn spent(&self) -> bool {
        self.used() > self.cap
    }

    fn take(&self, bytes: usize) -> bool {
        let taken = self.used.fetch_add(bytes, Ordering::Relaxed).saturating_add(bytes);
        taken <= self.cap
    }

    /// A chunk's size: small against a small budget, so its last chunks are
    /// not mostly empty.
    fn chunk(&self) -> usize {
        (self.cap / 64).clamp(4 << 10, MAX_CHUNK)
    }
}

pub(crate) struct ChunkedBuf {
    chunks: Vec<Vec<u8>>,
    budget: Arc<FillBudget>,
}

impl ChunkedBuf {
    pub(crate) fn new(budget: Arc<FillBudget>) -> Self {
        Self { chunks: Vec::new(), budget }
    }

    /// The bytes written.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.chunks.iter().map(Vec::len).sum()
    }

    /// The chunks, in order.
    pub(crate) fn chunks(&self) -> impl Iterator<Item = &[u8]> {
        self.chunks.iter().map(Vec::as_slice)
    }

    /// The bytes written, in one buffer.
    #[cfg(test)]
    pub(crate) fn into_vec(self) -> Vec<u8> {
        self.chunks.concat()
    }
}

impl Write for ChunkedBuf {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self.chunks.last_mut() {
            Some(last) if last.len() < last.capacity() => {
                let n = buf.len().min(last.capacity() - last.len());
                last.extend_from_slice(&buf[..n]);
                Ok(n)
            }
            _ => {
                let size = self.budget.chunk().max(buf.len());
                if !self.budget.take(size) {
                    return Err(io::Error::other("the stream's cache fill passed its share"));
                }
                let mut chunk = Vec::with_capacity(size);
                chunk.extend_from_slice(buf);
                self.chunks.push(chunk);
                Ok(buf.len())
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #13710 round 11 (review): a write never moves what was written, so
    /// the buffer never holds two copies of it.
    #[test]
    fn a_chunked_buffer_grows_without_copying() {
        let budget = FillBudget::new(u64::MAX);
        let mut buf = ChunkedBuf::new(budget.clone());
        buf.write_all(&[1; 1000]).unwrap();
        let first = buf.chunks[0].as_ptr();
        for _ in 0..5000 {
            buf.write_all(&[2; 1000]).unwrap();
        }
        assert_eq!(buf.chunks[0].as_ptr(), first, "the first chunk moved");
        assert_eq!(buf.len(), 5_001_000);
        assert!(budget.used() < buf.len() + MAX_CHUNK, "{} allocated", budget.used());
        let bytes = buf.into_vec();
        assert_eq!((bytes[999], bytes[1000], bytes.len()), (1, 2, 5_001_000));
    }

    /// #13710 round 12 (Astra): a chunk is taken from the shared budget
    /// before it is allocated, so the buffers never pass it, even by one
    /// large write.
    #[test]
    fn a_write_past_the_budget_is_refused_before_it_is_allocated() {
        let budget = FillBudget::new(10 << 20);
        let (mut a, mut b) = (ChunkedBuf::new(budget.clone()), ChunkedBuf::new(budget.clone()));
        a.write_all(&vec![0; 6 << 20]).unwrap();
        assert!(b.write_all(&vec![0; 5 << 20]).is_err(), "passed the shared budget");
        assert!(budget.spent());
        assert_eq!(a.len() + b.len(), 6 << 20, "nothing of the refused write was kept");
    }
}
