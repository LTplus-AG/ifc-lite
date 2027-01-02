// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cut-skip heuristics for boolean DIFFERENCE operations: preview-tier
//! small-cut dropping (#1286).

use crate::TessellationQuality;

/// Whether this tessellation tier drops sub-threshold boolean cuts (preview
/// tiers only). `Medium` (the default) and finer keep every cut, so their
/// geometry is byte-identical to before this optimization.
pub(crate) fn quality_skips_small_cuts(quality: TessellationQuality) -> bool {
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

/// True when `cutter`'s longest side is below [`fast_cut_skip_ratio`] of `host`'s, both
/// given as the sides of a bounding box: a small local cut. A host without extent has none.
pub(super) fn cutter_below_skip_ratio(host: [f64; 3], cutter: [f64; 3]) -> bool {
    let longest = |sides: [f64; 3]| sides[0].max(sides[1]).max(sides[2]);
    let h = longest(host);
    if h <= 0.0 {
        return false;
    }
    longest(cutter) / h < fast_cut_skip_ratio()
}
