// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cut-skip heuristics for boolean DIFFERENCE operations: preview-tier
//! small-cut dropping (#1286).

use crate::{Mesh, TessellationQuality};

/// Whether this tessellation tier drops sub-threshold boolean cuts (preview
/// tiers only). `Medium` (the default) and finer keep every cut, so their
/// geometry is byte-identical to before this optimization.
pub(super) fn quality_skips_small_cuts(quality: TessellationQuality) -> bool {
    matches!(quality, TessellationQuality::Lowest | TessellationQuality::Low)
}

/// Skip ratio for preview-mode small-cut dropping: cutter max-dimension as a
/// fraction of host max-dimension. Default 0.10 (≈ Manifold-era load times on
/// the steel corpus with no visible change to members). Native callers can tune
/// it via `IFC_LITE_FAST_CUT_RATIO`; in wasm (no env) the default applies.
pub(crate) fn fast_cut_skip_ratio() -> f64 {
    use std::sync::OnceLock;
    static R: OnceLock<f64> = OnceLock::new();
    *R.get_or_init(|| {
        std::env::var("IFC_LITE_FAST_CUT_RATIO")
            .ok()
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(0.10)
    })
}

/// True when `cutter`'s largest bounding-box dimension is below
/// [`fast_cut_skip_ratio`] of `host`'s — i.e. a small local cut worth skipping in
/// the preview tiers. Degenerate (zero-extent) hosts never skip.
pub(super) fn cutter_below_skip_ratio(host: &Mesh, cutter: &Mesh) -> bool {
    let max_dim = |m: &Mesh| -> f64 {
        let (mn, mx) = m.bounds();
        (((mx.x - mn.x) as f64).max((mx.y - mn.y) as f64)).max((mx.z - mn.z) as f64)
    };
    let h = max_dim(host);
    if h <= 0.0 {
        return false;
    }
    max_dim(cutter) / h < fast_cut_skip_ratio()
}
