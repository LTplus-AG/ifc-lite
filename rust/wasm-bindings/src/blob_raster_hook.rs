// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Internal WASM core <-> lazy `pkg-extras` bridge for `IfcBlobTexture`
//! PNG/JPEG decoding.
//!
//! Both exported symbol names are stripped from published `.d.ts` files and
//! wired privately by `scripts/lib/stitch-wasm-extras.mjs`, keeping the public
//! `@ifc-lite/wasm` and `@ifc-lite/wasm/extras` surfaces unchanged.

#[cfg(all(feature = "extras", not(feature = "core")))]
mod extras_decoder {
    use wasm_bindgen::prelude::*;

    /// Decode PNG/JPEG bytes using the built-in Rust decoder and return
    /// `[width_le4, height_le4, rgba...]`.
    #[wasm_bindgen(js_name = __ifcLiteDecodeBlobRaster)]
    pub fn decode_blob_raster_internal(bytes: &[u8]) -> Option<Vec<u8>> {
        let (rgba, width, height) = ifc_lite_geometry::raster_decoder::decode_builtin(bytes)?;
        let total = 8usize.checked_add(rgba.len())?;
        let mut out = Vec::new();
        out.try_reserve_exact(total).ok()?;
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        out.extend_from_slice(&rgba);
        Some(out)
    }
}

#[cfg(all(feature = "core", not(feature = "extras"), not(feature = "appearance")))]
mod core_hook {
    use js_sys::Function;
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;

    thread_local! {
        static CALLBACK: RefCell<Option<Function>> = const { RefCell::new(None) };
    }

    fn decode_via_js(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
        let callback = CALLBACK.with(|slot| slot.borrow().clone())?;
        let input = js_sys::Uint8Array::from(bytes);
        let value = match crate::js_catch::call1(&callback, &JsValue::NULL, &input.into()) {
            Ok(value) => value,
            Err(error) => {
                web_sys::console::warn_2(
                    &JsValue::from_str(
                        "[ifc-lite] Embedded IfcBlobTexture decoder threw; continuing without texture:",
                    ),
                    &error,
                );
                return None;
            }
        };
        if value.is_undefined() || value.is_null() {
            return None;
        }
        let array = value.dyn_into::<js_sys::Uint8Array>().ok()?;
        let len_u32 = array.length();
        let len = len_u32 as usize;
        if len < 8 {
            return None;
        }
        let mut header = [0u8; 8];
        array.subarray(0, 8).copy_to(&mut header);
        let width = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
        let height = u32::from_le_bytes([header[4], header[5], header[6], header[7]]);
        let max_dim = ifc_lite_geometry::raster_decoder::MAX_TEX_DIM;
        if width == 0 || height == 0 || width > max_dim || height > max_dim {
            return None;
        }
        let expected = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
        if len - 8 != expected {
            return None;
        }
        let mut rgba = Vec::new();
        rgba.try_reserve_exact(expected).ok()?;
        rgba.resize(expected, 0);
        array.subarray(8, len_u32).copy_to(&mut rgba);
        Some((rgba, width, height))
    }

    /// Install the internal JS callback that delegates `IfcBlobTexture`
    /// PNG/JPEG bytes to lazy `pkg-extras`.
    #[wasm_bindgen(js_name = __ifcLiteSetBlobRasterDecoder)]
    pub fn set_blob_raster_decoder_internal(callback: Option<Function>) {
        ifc_lite_geometry::raster_decoder::set_hook(decode_via_js);
        CALLBACK.with(|slot| *slot.borrow_mut() = callback);
    }
}
