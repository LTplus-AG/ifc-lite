// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Raster decoding for IFC surface textures (#961): PNG/JPEG → RGBA8, with hostile-header dimension bounds. Split from the
//! entity-resolution half (`texture`) so each stays within the module-size
//! house rule; no behaviour differences.

#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
use super::raster_size::{data_can_hold_pixels, jpeg_can_hold_pixels, reserve};
use ifc_lite_core::step_encoding::hex_val;

/// Upper bound on a decoded texture's width/height. 16384² RGBA ≈ 1 GiB — a
/// hostile/garbage image header claiming larger dimensions is rejected BEFORE
/// any pixel buffer is allocated, so a crafted file can't drive an OOM. Matches
/// the `IfcPixelTexture` bound.
pub const MAX_TEX_DIM: u32 = 16384;

/// Decode a PNG byte buffer to RGBA8. Returns `(rgba, width, height)`.
#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
fn decode_png(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    // png 0.18 requires the reader to be `BufRead + Seek`. `&[u8]` is `BufRead`
    // but not `Seek`, so wrap it in a `Cursor`, which satisfies both.
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    // EXPAND: palette → RGB, sub-8-bit grayscale → 8-bit, tRNS → alpha.
    // STRIP_16: 16-bit channels → 8-bit. Leaves Rgb/Rgba/Grayscale/GA at 8-bit.
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    // Reject an oversized header before `output_buffer_size()` allocates.
    let png_info = reader.info();
    if png_info.width == 0
        || png_info.height == 0
        || png_info.width > MAX_TEX_DIM
        || png_info.height > MAX_TEX_DIM
        || !data_can_hold_pixels(png_info, bytes.len())
    {
        return None;
    }
    // png 0.18 returns Option here (None on size overflow); propagate as a decode failure.
    let size = reader.output_buffer_size()?;
    let mut buf = reserve(size)?;
    buf.resize(size, 0);
    let info = reader.next_frame(&mut buf).ok()?;
    let (w, h) = (info.width, info.height);
    let px = (w as usize) * (h as usize);
    let src = &buf[..info.buffer_size()];
    let mut rgba = reserve(px * 4)?;
    match info.color_type {
        png::ColorType::Rgba => rgba.extend_from_slice(&src[..px * 4]),
        png::ColorType::Rgb => {
            for c in src.chunks_exact(3) {
                rgba.extend_from_slice(&[c[0], c[1], c[2], 255]);
            }
        }
        png::ColorType::Grayscale => {
            for &g in src.iter() {
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for c in src.chunks_exact(2) {
                rgba.extend_from_slice(&[c[0], c[0], c[0], c[1]]);
            }
        }
        // EXPAND should have removed Indexed; bail if a decoder ever leaves it.
        png::ColorType::Indexed => return None,
    }
    if rgba.len() != px * 4 {
        return None;
    }
    Some((rgba, w, h))
}

/// Decode a JPEG byte buffer to RGBA8. Returns `(rgba, width, height)`.
#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
fn decode_jpeg(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    let mut decoder = jpeg_decoder::Decoder::new(bytes);
    // Read just the headers first so an oversized image is rejected before the
    // full `decode()` allocates its pixel buffer.
    decoder.read_info().ok()?;
    let info = decoder.info()?;
    if info.width == 0
        || info.height == 0
        || info.width as u32 > MAX_TEX_DIM
        || info.height as u32 > MAX_TEX_DIM
        || !jpeg_can_hold_pixels(info.width, info.height, bytes.len())
    {
        return None;
    }
    let pixels = decoder.decode().ok()?;
    let (w, h) = (info.width as usize, info.height as usize);
    let px = w * h;
    let mut rgba = reserve(px * 4)?;
    match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => {
            for c in pixels.chunks_exact(3) {
                rgba.extend_from_slice(&[c[0], c[1], c[2], 255]);
            }
        }
        jpeg_decoder::PixelFormat::L8 => {
            for &g in pixels.iter() {
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        // L16 / CMYK32 are rare for IFC textures; bail to the white fallback.
        _ => return None,
    }
    if rgba.len() != px * 4 {
        return None;
    }
    Some((rgba, w as u32, h as u32))
}

/// Decode raster image bytes to RGBA8 by sniffing the magic bytes (PNG or
/// JPEG), so any `RasterFormat` string spelling resolves correctly.
#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
pub(crate) fn decode_raster_builtin(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.len() >= 8 && bytes[..8] == PNG_MAGIC {
        return decode_png(bytes);
    }
    // JPEG: starts with FF D8 FF.
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return decode_jpeg(bytes);
    }
    None
}

/// Decode raster image bytes via the built-in Rust decoder when compiled in,
/// or via the lazy `pkg-extras` hook on the wasm core bundle.
pub(super) fn decode_raster_image(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    crate::raster_decoder::decode(bytes)
}

/// Inspect supported raster headers without decoding pixel buffers. Hosts that
/// aggregate many embedded images can budget their allocations before decoding.
/// A successful header read does not certify the compressed pixel stream.
///
/// `step_binary` is a binary literal's raw hex, as
/// `AttributeValue::as_binary_hex` returns it. Byte decoding of binaries has
/// one home, `ifc_lite_core::decode_step_binary` (F4-1).
pub fn embedded_raster_dimensions(step_binary: &str) -> Option<(u32, u32)> {
    let hex = step_binary.trim().trim_matches('"').as_bytes();
    if hex.first() != Some(&b'0') { return None; }
    super::raster_header::dimensions(hex.len().saturating_sub(1) / 2, |i| {
        Some((hex_val(*hex.get(1 + i * 2)?)? << 4) | hex_val(*hex.get(2 + i * 2)?)?)
    })
}

#[cfg(test)]
fn raster_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    super::raster_header::dimensions(bytes.len(), |i| bytes.get(i).copied())
}

#[cfg(all(test, any(not(target_arch = "wasm32"), feature = "raster-decode")))]
#[path = "raster_budget_tests.rs"]
mod budget_tests;
