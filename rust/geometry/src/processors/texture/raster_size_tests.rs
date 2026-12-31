// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An image is checked against its own data before memory is reserved (#13373).

use super::super::raster::decode_raster_image;
use super::{data_can_hold_pixels, reserve};

/// One grey value everywhere, as small as the encoder can write it.
fn plain(width: u32, height: u32, depth: png::BitDepth) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_depth(depth);
    encoder.set_compression(png::Compression::High);
    encoder.set_filter(png::Filter::NoFilter);
    let mut info = png::Info::with_size(width, height);
    info.bit_depth = depth;
    let row = info.raw_row_length() - 1;
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&vec![0; row * height as usize]).unwrap();
    drop(writer);
    bytes
}

fn crc(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0, |crc, &byte| {
        (0..8).fold(crc ^ u32::from(byte), |crc, _| (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg()))
    })
}

/// `data` with its header rewritten to a 1-bit grey image of `width` x `height`.
fn with_header(mut data: Vec<u8>, width: u32, height: u32, interlaced: bool) -> Vec<u8> {
    data[16..20].copy_from_slice(&width.to_be_bytes());
    data[20..24].copy_from_slice(&height.to_be_bytes());
    data[24..29].copy_from_slice(&[1, 0, 0, 0, u8::from(interlaced)]);
    let sum = crc(&data[12..29]).to_be_bytes();
    data[29..33].copy_from_slice(&sum);
    data
}

fn can_hold(bytes: &[u8]) -> bool {
    let reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
    data_can_hold_pixels(reader.info(), bytes.len())
}

#[test]
fn an_image_its_data_cannot_hold_is_refused_before_memory_is_reserved_13373() {
    // The data of a single row under the header of many.
    let short = with_header(plain(8, 1, png::BitDepth::One), 2048, 2048, false);
    assert!(!can_hold(&short), "the header promises more than the data can hold");
    assert!(decode_raster_image(&short).is_none());
}

#[test]
fn a_large_plain_image_still_loads_13373() {
    let bytes = plain(2048, 2048, png::BitDepth::One);
    // Close to the best deflate can do, and far beyond it once expanded, so
    // comparing the expanded size would refuse this image.
    assert!(2048 * 2048 > bytes.len() * super::MAX_INFLATE, "{} bytes", bytes.len());
    let (rgba, width, height) = decode_raster_image(&bytes).expect("a valid image");
    assert_eq!((width, height, rgba.len()), (2048, 2048, 2048 * 2048 * 4));
    assert!(rgba.chunks_exact(4).all(|pixel| pixel == [0, 0, 0, 255]));
}

#[test]
fn a_large_plain_interlaced_image_still_loads_13373() {
    // The seven Adam7 passes: first column and row, then the step of each.
    const PASSES: [[usize; 4]; 7] =
        [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    let size = 2048usize;
    let stored: usize = PASSES.iter()
        .map(|[x, y, dx, dy]| (size - y).div_ceil(*dy) * (1 + (size - x).div_ceil(*dx).div_ceil(8))).sum();
    // The encoder cannot interlace. All rows of a black image are zeros, so
    // one long row of as many zeros has the same data.
    let row = plain(stored as u32 - 1, 1, png::BitDepth::Eight);
    let bytes = with_header(row, size as u32, size as u32, true);
    let (rgba, width, height) = decode_raster_image(&bytes).expect("a valid image");
    assert_eq!((width, height, rgba.len()), (2048, 2048, size * size * 4));
}

#[test]
fn a_size_without_memory_gives_no_buffer_13373() {
    assert!(reserve(isize::MAX as usize).is_none());
    assert!(reserve(64).is_some_and(|buffer| buffer.is_empty() && buffer.capacity() >= 64));
}

/// A grey JPEG with `scan` as its data. Both Huffman tables hold one code, a
/// single zero bit: "no difference" for DC, "end of block" for AC.
fn grey_jpeg(width: u16, height: u16, progressive: bool, scan: &[u8]) -> Vec<u8> {
    let ([h1, h0], [w1, w0]) = (height.to_be_bytes(), width.to_be_bytes());
    let mut bytes = vec![0xFF, 0xD8, 0xFF, 0xDB, 0, 67, 0];
    bytes.extend([1; 64]);
    bytes.extend([0xFF, if progressive { 0xC2 } else { 0xC0 }, 0, 11, 8, h1, h0, w1, w0, 1, 1, 0x11, 0]);
    for table in [0x00, 0x10] {
        bytes.extend([0xFF, 0xC4, 0, 20, table, 1]);
        bytes.extend([0; 16]);
    }
    // The first progressive scan carries the DC coefficients alone.
    bytes.extend([0xFF, 0xDA, 0, 8, 1, 1, 0, 0, if progressive { 0 } else { 63 }, 0]);
    bytes.extend(scan);
    bytes.extend([0xFF, 0xD9]);
    bytes
}

#[test]
fn a_jpeg_its_data_cannot_hold_is_refused_before_memory_is_reserved_13373() {
    // One byte of data under a header of 65,536 blocks. The decoder reads the
    // rest as zeros and would return a whole grey image.
    for progressive in [false, true] {
        assert!(decode_raster_image(&grey_jpeg(2048, 2048, progressive, &[0])).is_none());
    }
}

#[test]
fn a_large_plain_jpeg_still_loads_13373() {
    // The least data these images can have: one bit for the DC value of each
    // block and, unless progressive, one for its end.
    for (progressive, bits) in [(false, 2), (true, 1)] {
        let scan = vec![0; 256 * 256 * bits / 8];
        let (rgba, width, height) =
            decode_raster_image(&grey_jpeg(2048, 2048, progressive, &scan)).expect("a valid image");
        assert_eq!((width, height, rgba.len()), (2048, 2048, 2048 * 2048 * 4));
        assert!(rgba.chunks_exact(4).all(|pixel| pixel == [128, 128, 128, 255]));
    }
}
