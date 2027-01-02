// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]

//! Checks an embedded image against its data before memory is reserved for it.

/// The most bytes one byte of deflate data can stand for: a match of 258 bytes
/// takes at least two bits.
const MAX_INFLATE: usize = 258 * 8 / 2;

/// Whether `encoded` bytes of PNG can hold the pixels its header describes.
/// Compares the size as stored, before EXPAND: a filter byte and the packed
/// pixels per row. Adam7 cuts a row into several, each with its own filter byte
/// and padding, so an interlaced image needs at least as much. Counting the
/// whole file as image data leaves room for the zlib framing. A valid image
/// always passes.
pub(super) fn data_can_hold_pixels(info: &png::Info, encoded: usize) -> bool {
    info.raw_bytes() <= encoded.saturating_mul(MAX_INFLATE)
}

/// The most pixels one byte of a JPEG can stand for. Each block of 8 x 8 samples
/// takes at least one bit, and the components together have at least one block
/// for every two of the image: one of them has the full width in samples, one
/// the full height, and the other side is reduced by at most four.
const MAX_JPEG_PIXELS: usize = 8 * 64 * 2;

/// Whether `encoded` bytes of JPEG can hold the pixels its header describes. The
/// decoder reserves its planes from the header alone and reads missing data as
/// zeros, so a header of a few bytes could ask for over a gigabyte. A valid
/// image always passes.
pub(super) fn jpeg_can_hold_pixels(width: u16, height: u16, encoded: usize) -> bool {
    usize::from(width) * usize::from(height) <= encoded.saturating_mul(MAX_JPEG_PIXELS)
}

/// An empty buffer with room for `size` bytes, or `None` if there is no memory
/// for them: the element is then drawn without its texture.
pub(super) fn reserve(size: usize) -> Option<Vec<u8>> {
    let mut buffer = Vec::new();
    buffer.try_reserve_exact(size).ok()?;
    Some(buffer)
}

#[cfg(test)]
#[path = "raster_size_tests.rs"]
mod tests;
