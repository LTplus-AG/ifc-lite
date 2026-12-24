// SPDX-License-Identifier: MPL-2.0
//! The GLB file around a finished document.
//!
//! glTF wants the JSON before the geometry, so the packed shapes wait until
//! here. Each one is freed as soon as it is written: there is never a second
//! full copy of the geometry.

use std::io::{self, Write};

use crate::error::ExportError;

use super::scene::Document;

const HEADER: u64 = 12 + 8 + 8;

/// Size of the whole file, or [`ExportError::TooLarge`] past glTF's 32 bits.
pub(super) fn file_size(document: &Document) -> Result<u32, ExportError> {
    let total = HEADER + (document.json.len() as u64).next_multiple_of(4) + document.bin_len;
    u32::try_from(total).map_err(|_| ExportError::TooLarge { bytes: total })
}

/// `total` is [`file_size`]'s answer for this document.
pub(super) fn write(document: Document, total: u32, out: &mut impl Write) -> io::Result<()> {
    let Document { mut json, mut shapes, images, bin_len, .. } = document;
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
    for shape in &mut shapes {
        out.write_all(&std::mem::take(&mut shape.vertex))?;
    }
    let mut written = 0usize;
    for shape in &mut shapes {
        let index = std::mem::take(&mut shape.index);
        written += index.len();
        out.write_all(&index)?;
    }
    out.write_all(&[0; 3][..written.next_multiple_of(4) - written])?;
    for shape in &mut shapes {
        out.write_all(bytemuck::cast_slice(&std::mem::take(&mut shape.uv)))?;
    }
    for image in images {
        out.write_all(&image)?;
    }
    Ok(())
}

/// The file in one buffer. Its address space is reserved at once; the system
/// hands out the memory as it is filled, while the shapes are freed.
pub(super) fn to_vec(document: Document) -> Result<Vec<u8>, ExportError> {
    let total = file_size(&document)?;
    let mut out = Vec::with_capacity(total as usize);
    write(document, total, &mut out).expect("writing to memory cannot fail");
    debug_assert_eq!(out.len(), total as usize);
    Ok(out)
}
