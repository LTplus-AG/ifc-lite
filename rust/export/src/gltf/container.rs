// SPDX-License-Identifier: MPL-2.0
//! The GLB file around a finished document.
//!
//! glTF wants the JSON before the geometry, so the geometry waits until here.
//! Each block is freed as soon as it is written: there is never a second full
//! copy.

use std::io::{self, Write};

use crate::error::ExportError;

use super::scene::Document;

const HEADER: u64 = 12 + 8 + 8;

/// Size of the whole file in 64 bits: past 4 GiB it still tells the truth.
pub(super) fn projected_size(document: &Document) -> u64 {
    HEADER + (document.json.len() as u64).next_multiple_of(4) + document.bin_len
}

/// Size of the whole file, or [`ExportError::TooLarge`] past glTF's 32 bits.
/// A document past them has offsets that make no sense and is never written.
pub(super) fn file_size(document: &Document) -> Result<u32, ExportError> {
    let total = projected_size(document);
    if document.bin_len > super::chunker::buffer_limit() {
        return Err(ExportError::TooLarge { bytes: total });
    }
    u32::try_from(total).map_err(|_| ExportError::TooLarge { bytes: total })
}

/// `total` is [`file_size`]'s answer for this document.
pub(super) fn write(document: Document, total: u32, out: &mut impl Write) -> io::Result<()> {
    let Document { mut json, vertices, indices, uvs, images, bin_len, .. } = document;
    json.resize(json.len().next_multiple_of(4), b' ');
    out.write_all(b"glTF")?;
    for word in [2, total, json.len() as u32] {
        out.write_all(&word.to_le_bytes())?;
    }
    out.write_all(b"JSON")?;
    out.write_all(&json)?;
    drop(json);
    out.write_all(&(bin_len as u32).to_le_bytes())?;
    out.write_all(b"BIN\0")?;
    vertices.write(out)?;
    let odd = indices.len().next_multiple_of(4) - indices.len();
    indices.write(out)?;
    out.write_all(&[0; 3][..odd as usize])?;
    uvs.write(out)?;
    for image in images {
        out.write_all(&image)?;
    }
    Ok(())
}

/// The file in one buffer. Its address space is reserved at once; the system
/// hands out the memory as it is filled, while the blocks are freed.
pub(super) fn to_vec(document: Document) -> Result<Vec<u8>, ExportError> {
    let total = file_size(&document)?;
    let mut out = Vec::with_capacity(total as usize);
    write(document, total, &mut out).expect("writing to memory cannot fail");
    debug_assert_eq!(out.len(), total as usize);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GltfStats;

    fn document(json: &[u8], bin_len: u64) -> Document {
        Document {
            json: json.to_vec(),
            vertices: Default::default(),
            indices: Default::default(),
            uvs: Default::default(),
            images: Vec::new(),
            bin_len,
            stats: GltfStats::default(),
        }
    }

    /// Sizes are summed in 64 bits, so on wasm32 too a file past 4 GiB says how
    /// big it would be (#1516), and nothing is allocated for it.
    #[test]
    fn a_file_past_4_gib_is_refused_with_its_true_size() {
        assert_eq!(file_size(&document(b"0123456789", 20)), Ok(12 + 8 + 12 + 8 + 20));
        let total = 12 + 8 + 4 + 8 + 5_000_000_000;
        assert_eq!(projected_size(&document(b"{}", 5_000_000_000)), total);
        for bin in [5_000_000_000, u32::MAX as u64 - 8] {
            let bytes = projected_size(&document(b"{}", bin));
            assert_eq!(to_vec(document(b"{}", bin)), Err(ExportError::TooLarge { bytes }));
        }
    }

    #[test]
    fn both_chunks_are_padded_with_their_own_byte() {
        let mut d = document(b"{\"a\":1}", 8);
        d.indices.push(&[1; 6]);
        let file = to_vec(d).unwrap();
        assert_eq!(&file[20..28], b"{\"a\":1} ");
        assert_eq!(&file[36..], [1, 1, 1, 1, 1, 1, 0, 0]);
    }
}
