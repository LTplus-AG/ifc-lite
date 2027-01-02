// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cache the symbolic sidecar independently of the geometry response.

use super::has_entry;
use crate::error::ApiError;
use crate::services::cache::DiskCache;
use ifc_lite_processing::SymbolicDataWithProvenance;

/// Build the symbolic-data cache key for a given file cache key.
/// v2 requires direct fill provenance (#4459); v1 remains decodable but is
/// not a fresh extraction for 3D routing. Geometry namespaces stay unchanged.
/// v3 re-bases the stream by the mesh frame selection, placement-bounds
/// fallback included (#4665). A v2 entry for a model the sampler cannot read
/// is left unshifted, up to the whole offset away from the meshes.
/// v4 re-bases it by the frame the SERVER's own meshes were baked in (#4706). For a model whose
/// `IfcSite` placement is translated, a v3 entry decodes cleanly and draws the 2D symbols
/// hundreds of metres from the geometry they annotate.
/// v5 adds each fill's authored `style` (#12726); v4 entries lack it.
/// v6 draws grid axes on an `IfcIndexedPolyCurve` (#14117); v5 entries lack those axes.
/// v7 to v16 move with viewer output revisions 8 to 17. v10 also covers curved grid axes (#14579/#15050), and v13 covers per-project symbol units (#15961).
///
/// The 2D symbol stream (`IfcAnnotation` + `IfcGrid`) is cached separately
/// from geometry so binary-transport endpoints (Parquet, optimized Parquet,
/// cached geometry) can expose it via `GET /api/v1/parse/symbolic/{cache_key}`,
/// mirroring how the data model is cached and fetched (issue #900). `cache_key`
/// is the full `{hash}-{opening_filter}` key, matching the value embedded in
/// each response's metadata header.
pub(crate) fn symbolic_cache_key(cache_key: &str) -> String {
    format!("{}-symbolic-v16", cache_key)
}

/// Serialize symbolic data and write it to the cache under `{cache_key}-symbolic-v16`.
///
/// Always stores the JSON (even when empty) so the fetch endpoint can return a
/// definitive `200` with empty arrays rather than looping on `202`.
pub(crate) async fn cache_symbolic_data(cache: &DiskCache, cache_key: &str, symbolic: &impl serde::Serialize) {
    match serde_json::to_vec(symbolic) {
        Ok(bytes) => {
            let key = symbolic_cache_key(cache_key);
            if let Err(e) = cache.set_bytes(&key, &bytes).await {
                tracing::error!(error = %e, cache_key = %cache_key, "Failed to cache symbolic data");
            } else {
                tracing::debug!(cache_key = %key, size = bytes.len(), "Symbolic data cached");
            }
        }
        Err(e) => {
            tracing::error!(error = %e, "Failed to serialize symbolic data for caching");
        }
    }
}

/// Whether symbolic data is cached for `cache_key`.
///
/// The optimized-Parquet route's parse is what writes the symbolic sidecar, so
/// a replay that skips the parse must first check the sidecar is there. Without
/// this, a body entry that outlived its symbolic entry replays forever and
/// `GET /api/v1/parse/symbolic/{cache_key}` answers `404` for a sidecar the
/// client was promised -- the same shape as the geometry/data-model trap in
/// #3869.
///
pub(crate) async fn has_cached_symbolic(cache: &DiskCache, cache_key: &str) -> Result<bool, ApiError> {
    has_entry(cache, &symbolic_cache_key(cache_key)).await
}

/// Load cached symbolic data for `cache_key`. `None` when the entry is
/// absent or unusable (#7676: the replay that needs it is then a miss, rather
/// than a replay that silently drops the model's 2D symbols).
pub(crate) async fn load_cached_symbolic(
    cache: &DiskCache,
    cache_key: &str,
) -> Result<Option<SymbolicDataWithProvenance>, ApiError> {
    cache.read_usable_json(&symbolic_cache_key(cache_key)).await
}
