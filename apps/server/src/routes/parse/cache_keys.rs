// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cache-key builders and symbolic-data cache helpers shared by the parse endpoints.

use super::ParseQuery;
use crate::error::ApiError;
use crate::services::cache::DiskCache;
use crate::services::{DataModelEntities, OpeningFilterMode, ParquetLayout};
use ifc_lite_processing::TessellationQuality;

mod symbolic;
pub(crate) use symbolic::{
    cache_symbolic_data, has_cached_symbolic, load_cached_symbolic, symbolic_cache_key,
};

/// Cache-key segment for a tessellation level. Empty for the default level so
/// every pre-existing cache entry (all written at implicit `medium`) stays
/// valid; non-default levels get distinct entries.
pub(super) fn quality_cache_suffix(quality: TessellationQuality) -> String {
    if quality == TessellationQuality::default() {
        String::new()
    } else {
        format!("-q{}", quality.label())
    }
}

/// Shared request identity: file hash, opening filter, quality and slicing.
/// Bare-hash endpoints reconstruct the same seed without needing file bytes.
pub(crate) fn cache_key_from_parts(
    hash: &str,
    opening_filter: OpeningFilterMode,
    quality: TessellationQuality,
    layer_slicing: bool,
) -> String {
    format!(
        "{}-{}{}{}",
        hash,
        opening_filter.cache_key_suffix(),
        quality_cache_suffix(quality),
        if layer_slicing { "-layers" } else { "" }
    )
}

/// Whether `hash` has the shape [`DiskCache::generate_key`] produces: 64
/// lowercase hex characters.
///
/// Lives beside [`cache_key_from_parts`] because that is what it protects. The
/// hash a client supplies is concatenated into `{hash}-{filter}{quality}` and
/// the namespace suffix (`-parquet-v34`, `-datamodel-v27`, ...) is appended after
/// it, so a caller-shaped string is a caller-shaped cache key. Checking the
/// shape keeps the value to the one job it has, naming a file.
///
/// Applied by the hash-only stream probe (#3901). The two older hash-taking
/// endpoints, `check_cache` and `get_cached_geometry`, do NOT call it yet: a
/// malformed hash there names a key nobody wrote and gets a 404, which is a
/// correct answer by a different route. Tightening them is a behaviour change
/// to a published surface and is deliberately not part of #3901.
pub(crate) fn is_file_digest(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The one rejection for a path segment that is not a file digest, shared by
/// every route that takes one so the rule is spelled once. The value itself
/// is not echoed: it is caller-controlled text, and its length plus the rule
/// is all a caller needs.
pub(crate) fn not_a_file_digest(value: &str) -> crate::error::ApiError {
    crate::error::ApiError::BadRequest(format!(
        "expected a file's sha256 content hash (64 lowercase hex characters); got {} character(s)",
        value.chars().count()
    ))
}

/// Request-level cache key: file hash plus opening-filter, quality and layer-slicing suffixes.
pub(crate) fn request_cache_key(data: &[u8], query: &ParseQuery, quality: TessellationQuality) -> String {
    cache_key_from_parts(
        &DiskCache::generate_key(data),
        query.opening_filter,
        quality,
        query.layer_slicing,
    )
}
/// Typed `ParseResponse` cache key for the JSON transport.
///
/// Versioned SEPARATELY from [`request_cache_key`], which is the client-facing
/// identifier and the seed for the parquet keys — bumping that would needlessly
/// invalidate every parquet entry too.
///
/// Introduced at `v2` with issue #1841: the JSON route now emits Y-up meshes
/// like every other transport, so the pre-existing (unversioned) entries hold
/// raw IFC Z-up meshes and would silently serve a ROTATED model to a client
/// that rightly expects the uniform wire frame. A new suffix retires them.
/// v3 adds direct symbolic fill provenance (#4459), retiring otherwise valid
/// JSON responses that cannot suppress duplicate 3D fills.
/// v4 adds the `IfcMapConversionScaled` factors to `metadata.georeferencing`
/// (#4653). A v3 entry has no factor fields, decodes cleanly with every factor
/// defaulted to 1, and a client applying them places a scaled file wrong.
/// v5 carries the embedded `symbolic_data` in the frame this response's own meshes are in (#4706).
/// This entry is the whole response and is returned BEFORE any extraction runs, so raising
/// [`symbolic_cache_key`] alone leaves the JSON endpoint replaying old symbols.
/// v7 with PROCESSING-5 (#7691): `metadata.schema_version` is header-only; GUID or DATA text no
/// longer reports IFC4 (many IFC2X3 models were cached as IFC4).
/// v8 with #12726: `symbolic_data.fills[]` carries authored `style`
/// (none/solid/hatch); v7 entries have no `style` and read back as outlines.
/// v9 with #13749: space/zone mesh `properties` bounded ranges and references.
/// v10 with #14116, #14195, #14198 and the fixes released with them: meshes, grid axes (#14117).
/// v11: the changes listed in #14534: openings, cuts, extrusions, curved faces, failure counts.
/// v12 to v15 with viewer output revisions 9 to 12: geometry changes after #14534, #14729, #15030 and #15223.
/// Bump again on any change to what `ParseResponse` means on the wire.
/// v16 adds project unit scales and statuses (#15311).
/// v17 retires meshes from before viewer revision 13, including sloped opening fixes (#15828).
/// v18 retires meshes and symbols from before viewer revision 14 (including #15961, #15839, #15963, #15985, #16032, #15967, #15969, #15918).
/// v19 retires meshes and symbols from before viewer revision 15 (including #16026 and the post-rev-14 geometry batch).
/// v20 retires meshes and symbols from before viewer revision 16 (post-rev-15 geometry fixes).
/// v21 retires georeferences of a later project read in the first project's units (#14634), with viewer revision 17.
/// v22 retires meshes from before the geometry fixes after 20.1.0 (viewer revision 18).
/// v23 retires meshes from before the next batch of geometry fixes after revision 18 (viewer revision 19).
pub(crate) fn json_response_cache_key(cache_key: &str) -> String {
    format!("{cache_key}-json-v23")
}

/// The flat Parquet geometry entry for a request cache key, under the LAYOUT
/// the client asked for.
///
/// THE definition of that suffix. It used to be a literal repeated in four
/// writers and readers of one cache slot, where a missed bump gives a reader
/// looking up a key nobody writes, or worse a writer storing under a version
/// an old reader still serves.
///
/// The two layouts get SEPARATE namespaces (`-parquet-v34` / `-parquet-v35`,
/// from `ParquetLayout::cache_suffix`) rather than one versioned slot, and the
/// reason is that a version bump cannot do the job here. A cache key
/// namespaces server-side entries; it has no bearing on which client is
/// asking. Bumping one shared key would have retired the v5 entries and then
/// handed every client -- including one pinned to a `@ifc-lite/server-client`
/// that predates #3888 -- a freshly generated v6 blob it decodes without error
/// and draws wrong. Two namespaces plus an opt-in signal means a client that
/// did not ask for the shared layout can never be served it, from cache or
/// from a live parse, and the two entries coexist instead of evicting each
/// other on every request.
///
/// `v8` / `v9` since #5984 added the `metallic` / `roughness` finish columns: an older entry
/// replays with no finish, where absence reads exactly like "unauthored" (the same reason #3215
/// took the flat layout v4 -> v5 for the source-id columns). Neither reuses `v6`: that was the
/// shared layout's namespace before #5130 moved it to `v7`, and such blobs may still be on disk.
/// `v10` / `v11` with #14116, #14195, #14198 and the geometry fixes released with them.
/// `v12`/`v13` to `v20`/`v21` with the changes listed at `v11` to `v15` of [`json_response_cache_key`].
/// Flat v22 and shared v23 carry the corrected meshes for viewer revision 13.
/// Flat v24 and shared v25 carry the corrected meshes for viewer revision 14.
/// Flat v26 and shared v27 carry the corrected meshes for viewer revision 15.
/// Flat v28 and shared v29 carry the corrected meshes for viewer revision 16.
/// Flat v30 and shared v31 hold the same meshes; they move with their metadata (viewer revision 17, #14634).
/// Flat v32 and shared v33 carry the corrected meshes for viewer revision 18.
/// Flat v34 and shared v35 carry the corrected meshes for viewer revision 19.
/// Both advance by two so the new flat key never reuses the previous shared key.
pub(crate) fn parquet_geometry_key(cache_key: &str, layout: ParquetLayout) -> String {
    format!("{cache_key}-{}", layout.cache_suffix())
}

/// The flat Parquet metadata entry (the `X-IFC-Metadata` header) for a request
/// cache key. THE definition of that suffix, for the same reason as above.
///
/// NOT keyed by layout: it holds the metadata header, which is identical for both
/// layouts of the same file. A hit needs the geometry entry too, so the layouts
/// still cannot cross-serve. Raise it with the geometry keys whenever mesh output
/// changes, or an old header can replay beside new meshes (see `v7`).
///
/// `v5` with #4653: the header's `metadata.georeferencing` gained the
/// `IfcMapConversionScaled` factors, and a `v4` header replays them as 1 (see
/// [`json_response_cache_key`]). The geometry keys stay put: a miss here
/// re-parses, and the parse rewrites the geometry entry beside it.
/// `v6` with PROCESSING-5 (#7691): `metadata.schema_version` is now
/// header-only; GUID or DATA text no longer reports IFC4. Geometry keys stay
/// put for the same reason as `v5`.
/// `v7` with the geometry fixes (#14116, #14195, #14198, ...): this is written after the geometry,
/// so a `v6` header (old mesh counts) could otherwise replay beside new meshes. `v8` with
/// `-parquet-v12` / `-parquet-v13`, for the same reason and for its failure counts. `v9` to `v12` with viewer output revisions 9 to 12.
/// v13 adds project unit scales and statuses (#15311).
/// v14 keeps mesh counts paired with viewer revision 13 geometry.
/// v15 keeps mesh counts paired with viewer revision 14 geometry.
/// v16 keeps mesh counts paired with viewer revision 15 geometry.
/// v17 keeps mesh counts paired with viewer revision 16 geometry.
/// v18 adds the units of a later project's georeference (#14634), with viewer revision 17.
/// v19 keeps mesh counts paired with viewer revision 18 geometry.
/// v20 keeps mesh counts paired with viewer revision 19 geometry.
pub(crate) fn parquet_metadata_key(cache_key: &str) -> String {
    format!("{cache_key}-parquet-metadata-v20")
}

/// Build the parquet geometry cache key from a file hash and opening filter,
/// for the endpoints that receive a bare hash rather than the bytes.
pub(crate) fn parquet_cache_key(
    hash: &str,
    opening_filter: OpeningFilterMode,
    quality: TessellationQuality,
    layout: ParquetLayout,
    layer_slicing: bool,
) -> String {
    parquet_geometry_key(
        &cache_key_from_parts(hash, opening_filter, quality, layer_slicing),
        layout,
    )
}

/// Build the parquet metadata cache key for a given file hash and opening filter.
pub(crate) fn parquet_metadata_cache_key(
    hash: &str,
    opening_filter: OpeningFilterMode,
    quality: TessellationQuality,
    layer_slicing: bool,
) -> String {
    parquet_metadata_key(&cache_key_from_parts(hash, opening_filter, quality, layer_slicing))
}

/// Build the optimized-Parquet body cache key for a given file cache key.
///
/// `POST /api/v1/parse/parquet/optimized` was added without a key of its own,
/// so its response had nowhere to be stored and every request re-parsed the
/// file while the flat route beside it replayed from disk (issue #3889). This
/// is that key.
///
/// Deliberately a DIFFERENT namespace from `-parquet-v35`: the two routes emit
/// different payloads (quantized vertices, deduplicated shapes, byte colours),
/// so a hit on one must never satisfy the other.
///
/// `v1` is the ara3d BOS payload as it stands after #3595 (rotation-aware instancing). Bump on
/// EVERY change to the optimized payload's columns, to what one of them means, OR to the geometry
/// pipeline behind them -- this key covers `process` output just as [`parquet_cache_key`] does, and
/// that key's own `v3` -> `v4` bump was a pipeline change with no column change at all. In
/// practice: a bump of `-parquet-v35` almost always needs a bump here too. Otherwise a warm cache
/// replays a pre-change blob that the decoder reads cleanly, and the change is silently absent.
///
/// `v2` with #5130: `MeshGeometryKey` gained `normals_hash`. No optimized payload is expected to
/// change -- bumped under this key's own rule (every change to the dedup behind the payload).
/// `v4` with #14116, #14195, #14198 and the geometry fixes released with them.
/// `v5` to `v9` with the changes listed at `v11` to `v15` of [`json_response_cache_key`].
/// v10 carries the same geometry corrections as flat v22.
/// v11 carries the same geometry corrections as flat v24.
/// v12 carries the same geometry corrections as flat v26.
/// v13 carries the same geometry corrections as flat v28.
/// v14 moves with flat v30.
/// v15 moves with flat v32.
/// v16 moves with flat v34.
pub(crate) fn parquet_optimized_cache_key(cache_key: &str) -> String {
    format!("{cache_key}-parquet-optimized-v16")
}

/// Build the optimized-Parquet metadata cache key for a given file cache key.
///
/// Holds the serialized `X-IFC-Metadata` header, `optimization_stats` included,
/// so a replay carries the same stats the live parse reported. Distinct from
/// the flat route's `-parquet-metadata-v20` for the same reason the bodies are.
/// A replay needs both entries. Raising the body key means raising this one too (see `v5`).
///
/// `v2` with #4653: the header's `metadata.georeferencing` gained the
/// `IfcMapConversionScaled` factors. The body keeps `v1`: a metadata miss
/// re-parses, and the parse rewrites the body in place.
/// `v3` with #5129: the header gained `data_model_stats`, mirroring `ParquetMetadataHeader`. A
/// `v2` header replays with the field absent, which is a correct decode
/// (`#[serde(skip_serializing_if)]`) of a header that silently no longer describes what this route
/// now does -- it produces a data model too. The body keeps `v1`: a metadata miss re-parses, and
/// the parse rewrites the body (and now the data model) in place.
/// `v4` with PROCESSING-5 (#7691): `metadata.schema_version` is now
/// header-only; GUID or DATA text no longer reports IFC4. The body keeps its
/// key: a metadata miss re-parses and rewrites it.
/// `v5` to `v10` with the geometry fixes, for the same reason as `v7` to `v12` of
/// [`parquet_metadata_key`].
/// v11 adds project unit scales and statuses (#15311).
/// v12 pairs with optimized v10.
/// v13 pairs with optimized v11.
/// v14 pairs with optimized v12.
/// v15 pairs with optimized v13.
/// v16 pairs with optimized v14 and adds the units of a later project's georeference (#14634).
/// v17 pairs with optimized v15.
/// v18 pairs with optimized v16.
pub(crate) fn parquet_optimized_metadata_cache_key(cache_key: &str) -> String {
    format!("{cache_key}-parquet-optimized-metadata-v18")
}

/// Build the data-model cache key for a given file cache key.
///
/// One definition for the writers (`parse_parquet`, `parse_parquet_stream`) and
/// the reader (`get_data_model`): three separate literals could disagree, and a
/// reader looking up a key nobody writes answers `202` forever.
///
/// Advance this version when a cached table would preserve obsolete values. v18 and v19: raised with viewer
/// output revisions 11 and 12. v17: elements a container aggregates or nests, storeys of parts, `has_geometry` (#14614).
/// v16: containers too large to read (#14718). v15: storeys of spaces (#14643). v12 to v14: raised with the other keys.
/// v11: association, property and quantity fixes (#14106, #14227), spatial child lists without duplicates (#14060).
/// v10: direct materials, tapered profile ends. v9: storeys of elements in spaces (#11468).
/// The entities variant (#6034) is a separate namespace. The full and rooted
/// entries share a version and neither can answer for the other:
/// a client that asked for the rooted table must not be handed 60 MB it asked
/// not to download, and one that did not must not lose rows it looks up.
/// v20 adds property and quantity unit columns (#15311).
/// v21 refreshes geometry-dependent fields such as has_geometry for viewer revision 13.
/// v22 refreshes geometry-dependent fields such as has_geometry for viewer revision 14.
/// v23 refreshes geometry-dependent fields such as has_geometry for viewer revision 15.
/// v24 refreshes geometry-dependent fields such as has_geometry for viewer revision 16.
/// v25 moves with viewer revision 17 (#14634).
/// v26 refreshes geometry-dependent fields such as has_geometry for viewer revision 18.
/// v27 refreshes geometry-dependent fields such as has_geometry for viewer revision 19.
pub(crate) fn data_model_cache_key(cache_key: &str, entities: DataModelEntities) -> String {
    format!("{cache_key}-datamodel{}-v27", entities.cache_infix())
}

/// Where a background fill records why it refused a data model (#7675: a
/// table over its size budget), so `GET /parse/data-model` answers 400 with
/// the reason instead of the terminal 404 for an entry nothing will write.
pub(crate) fn data_model_refusal_key(data_model_key: &str) -> String {
    format!("{data_model_key}-refused")
}

/// Whether a data model at the CURRENT payload version is cached for
/// `cache_key`.
///
/// Geometry and the data model are versioned separately, so a geometry entry
/// outlives a data-model bump. Every geometry short-circuit must ask this
/// before returning early: without it a deployment holding pre-bump entries
/// reports a geometry hit, the client skips the upload (or the replay path
/// skips the parse), nothing ever writes the current data-model key, and
/// `fetchDataModel` polls a key nobody writes until it times out — geometry on
/// screen with no properties and no error (issue #3869). Answering `false`
/// costs one re-parse and rewrites both entries.
///
/// An existence check: it stats the entry and never reads it (#7676).
/// A store that cannot be read is `Err`, like every cache read.
///
/// Asks about the entities VARIANT the request selects (#6034): a replay that
/// skips the parse must not strand a client polling for the rooted table when
/// only the full one was ever written, or the reverse.
pub(crate) async fn has_current_data_model(
    cache: &DiskCache,
    cache_key: &str,
    entities: DataModelEntities,
) -> Result<bool, ApiError> {
    has_entry(cache, &data_model_cache_key(cache_key, entities)).await
}

/// Whether the optimized-Parquet metadata header is cached for `cache_key`.
///
/// The cheap pre-filter for the optimized route's `?sha256=` probe (#5128),
/// mirroring [`has_parquet_metadata`] for the flat route: a few hundred bytes,
/// against the body's whole-model size. It is never the decision --
/// [`super::parquet_optimized_replay::try_cached_optimized_parquet`] still
/// makes that, and a metadata entry present with no body beside it (or no
/// symbolic sidecar) still falls through to the 404 the probe answers on a
/// miss.
pub(crate) async fn has_optimized_metadata(cache: &DiskCache, cache_key: &str) -> Result<bool, ApiError> {
    has_entry(cache, &parquet_optimized_metadata_cache_key(cache_key)).await
}

/// Whether the Parquet metadata header is cached for `cache_key`.
///
/// The hash-only stream probe (#3901) asks this, plus
/// [`has_current_data_model`], BEFORE it takes an admission slot, so the
/// common miss (a file the server has never seen) is answered by index
/// lookups rather than by charging a parse slot for a disk lookup. That is
/// only safe because these read no content (#7676: they used to read the
/// whole data-model Parquet). `check_cache` asks it too, because its hit sends the client to a
/// fetch that needs the header (#4675). It is a pre-filter, never the
/// decision: [`try_cached_replay`] still makes that, and a metadata entry
/// present here with no geometry beside it falls through to the same 404.
///
/// [`try_cached_replay`]: super::cached_replay::try_cached_replay
pub(crate) async fn has_parquet_metadata(cache: &DiskCache, cache_key: &str) -> Result<bool, ApiError> {
    has_entry(cache, &parquet_metadata_key(cache_key)).await
}

/// Whether `key` has an entry with content on disk: [`DiskCache::lookup`],
/// which stats the blob and never reads it (#7676, SERVER-6). These are
/// pre-filters; the reader that acts on an entry still decides, and an entry
/// that turns out unusable there is evicted, so this answers `false` for it
/// from then on.
async fn has_entry(cache: &DiskCache, key: &str) -> Result<bool, ApiError> {
    Ok(cache.lookup(key).await?.is_some())
}

/// The stored size of `key`'s entry, `0` when it has none: what a read of it
/// is admitted for (see [`DiskCache::lookup`], which reads nothing).
pub(crate) async fn stored_size(cache: &DiskCache, key: &str) -> Result<u64, ApiError> {
    Ok(cache.lookup(key).await?.map_or(0, |entry| entry.size()))
}
