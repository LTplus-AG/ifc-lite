// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Internal raster-decode hook for `IfcBlobTexture` PNG/JPEG payloads.
//!
//! Native builds and wasm bundles compiled with `raster-decode` always run the
//! built-in Rust `png`/`jpeg-decoder` path directly. The cold-start wasm core
//! bundle omits those crates and installs a hook that delegates to the exact
//! same built-in decoder inside lazy `pkg-extras`.

use std::sync::OnceLock;

pub const MAX_TEX_DIM: u32 = crate::processors::texture::raster::MAX_TEX_DIM;

pub type RasterDecoderHook = fn(&[u8]) -> Option<(Vec<u8>, u32, u32)>;

static HOOK: OnceLock<RasterDecoderHook> = OnceLock::new();

/// Install the process-wide raster decoder hook. First installation wins.
pub fn set_hook(hook: RasterDecoderHook) -> bool {
    HOOK.set(hook).is_ok()
}

/// Decode PNG/JPEG bytes using the built-in Rust decoder.
#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
pub fn decode_builtin(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    crate::processors::texture::raster::decode_raster_builtin(bytes)
}

#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
pub(crate) fn decode(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    decode_builtin(bytes)
}

#[cfg(all(target_arch = "wasm32", not(feature = "raster-decode")))]
pub(crate) fn decode(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    HOOK.get().and_then(|hook| hook(bytes))
}
