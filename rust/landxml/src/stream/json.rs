/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! One JSON writer for every stream size check and payload.
//!
//! Most size checks only need a length, so they count bytes without keeping
//! them. Counting and keeping go through the same writer type: a separate
//! counter beside `serde_json::to_vec` would compile every streamed value's
//! serializer twice into the wasm engine.

use serde::Serialize;

struct JsonOutput {
    bytes: Option<Vec<u8>>,
    len: usize,
}

impl std::io::Write for JsonOutput {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.len = self.len.saturating_add(buf.len());
        if let Some(bytes) = &mut self.bytes {
            bytes.extend_from_slice(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn write<T: Serialize + ?Sized>(
    value: &T,
    bytes: Option<Vec<u8>>,
) -> Result<JsonOutput, serde_json::Error> {
    let mut output = JsonOutput { bytes, len: 0 };
    serde_json::to_writer(&mut output, value)?;
    Ok(output)
}

/// Byte length of `value`'s compact JSON, without allocating it.
pub(crate) fn json_len<T: Serialize + ?Sized>(value: &T) -> Result<usize, serde_json::Error> {
    Ok(write(value, None)?.len)
}

/// `value`'s compact JSON: the same bytes as `serde_json::to_vec`.
pub(crate) fn json_bytes<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>, serde_json::Error> {
    Ok(write(value, Some(Vec::with_capacity(128)))?
        .bytes
        .unwrap_or_default())
}
