// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The streamed cache fill's buffer: written in chunks, so growing it never
//! copies what was written. A `Vec<u8>` doubles and copies, holding the old
//! and the new buffer at once: up to three times the fill for a moment,
//! which the fill's share of the stream's reserve did not cover (#13710).

use std::io::{self, Write};

/// The size of a new chunk, or of a write past it.
const CHUNK: usize = 1 << 20;

#[derive(Default)]
pub(crate) struct ChunkedBuf(Vec<Vec<u8>>);

impl ChunkedBuf {
    /// The bytes allocated: what was written, and the rest of the last chunk.
    pub(crate) fn capacity(&self) -> usize {
        self.0.iter().map(Vec::capacity).sum()
    }

    /// The bytes written.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.0.iter().map(Vec::len).sum()
    }

    /// The bytes written, in one buffer: a copy, made once at the end.
    pub(crate) fn into_vec(self) -> Vec<u8> {
        self.0.concat()
    }
}

impl Write for ChunkedBuf {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self.0.last_mut() {
            Some(last) if last.len() < last.capacity() => {
                let n = buf.len().min(last.capacity() - last.len());
                last.extend_from_slice(&buf[..n]);
                Ok(n)
            }
            _ => {
                let mut chunk = Vec::with_capacity(CHUNK.max(buf.len()));
                chunk.extend_from_slice(buf);
                self.0.push(chunk);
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
        let mut buf = ChunkedBuf::default();
        buf.write_all(&[1; 1000]).unwrap();
        let first = buf.0[0].as_ptr();
        for _ in 0..5000 {
            buf.write_all(&[2; 1000]).unwrap();
        }
        assert_eq!(buf.0[0].as_ptr(), first, "the first chunk moved");
        assert_eq!(buf.len(), 5_001_000);
        assert!(buf.capacity() < buf.len() + CHUNK, "{} allocated", buf.capacity());
        let bytes = buf.into_vec();
        assert_eq!((bytes[999], bytes[1000], bytes.len()), (1, 2, 5_001_000));
    }
}
