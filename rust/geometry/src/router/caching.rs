// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometry hash caching for deduplication of repeated geometry.

use super::GeometryRouter;
use crate::Mesh;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

impl GeometryRouter {
    /// Compute hash of mesh geometry for deduplication.
    /// Uses FxHasher for speed — we don't need cryptographic hashing.
    ///
    /// For meshes with >MAX_HASH_ELEMENTS values, samples positions evenly
    /// instead of hashing all data. Combined with vertex/index count matching,
    /// this gives excellent collision resistance at O(1) cost per mesh.
    #[inline]
    pub(super) fn compute_mesh_hash(mesh: &Mesh) -> u64 {
        use rustc_hash::FxHasher;
        let mut hasher = FxHasher::default();

        // Hash vertex count and index count first for fast rejection
        let pos_len = mesh.positions.len();
        let idx_len = mesh.indices.len();
        pos_len.hash(&mut hasher);
        idx_len.hash(&mut hasher);

        // For small meshes, hash everything. For large meshes, sample evenly.
        // 128 samples × (positions + indices) = 256 hash ops max, regardless of mesh size.
        const MAX_HASH_ELEMENTS: usize = 128;

        if pos_len <= MAX_HASH_ELEMENTS {
            for pos in &mesh.positions {
                pos.to_bits().hash(&mut hasher);
            }
        } else {
            // Sample evenly across positions
            let step = pos_len / MAX_HASH_ELEMENTS;
            for i in (0..pos_len).step_by(step).take(MAX_HASH_ELEMENTS) {
                mesh.positions[i].to_bits().hash(&mut hasher);
            }
            // Always include last few values (catch tail differences)
            if pos_len >= 3 {
                mesh.positions[pos_len - 1].to_bits().hash(&mut hasher);
                mesh.positions[pos_len - 2].to_bits().hash(&mut hasher);
                mesh.positions[pos_len - 3].to_bits().hash(&mut hasher);
            }
        }

        if idx_len <= MAX_HASH_ELEMENTS {
            for idx in &mesh.indices {
                idx.hash(&mut hasher);
            }
        } else {
            let step = idx_len / MAX_HASH_ELEMENTS;
            for i in (0..idx_len).step_by(step).take(MAX_HASH_ELEMENTS) {
                mesh.indices[i].hash(&mut hasher);
            }
            if idx_len >= 3 {
                mesh.indices[idx_len - 1].hash(&mut hasher);
                mesh.indices[idx_len - 2].hash(&mut hasher);
                mesh.indices[idx_len - 3].hash(&mut hasher);
            }
        }

        hasher.finish()
    }

    /// FULL (non-sampling) **128-bit** content hash of a mesh's local geometry,
    /// used for the instancing `rep_identity` of a direct solid. See
    /// [`super::super::instancing`]'s correctness contract for what the key has
    /// to cover and why: it has no equality guard behind it, so a buffer the
    /// shard ships but the key omits is a guaranteed swap, not a rare collision.
    /// That is how `normals` came to be served from the wrong template (#8287).
    ///
    /// Hashes EVERY position, normal and index into two independent FxHasher
    /// streams (different seeds), giving a 128-bit key. BIT patterns, for the
    /// reason [`meshes_equal`] gives for comparing them: a `-0.0` normal is not
    /// the `+0.0` one, and these buffers ship to the consumer as bytes.
    ///
    /// All three lengths go in BEFORE the values, which is what keeps the buffer
    /// boundaries in the key: positions and normals stream as one concatenated
    /// run, so without the lengths a value moving from one into the other would
    /// leave the digest unchanged.
    ///
    /// `ifc_lite_core::hash::ContentHash` (xxh3-128, length-framed per run) is
    /// the better shape for this and is measurably faster even hashing the extra
    /// buffer, but its streaming state heap-allocates once per construction,
    /// which `router_construction_allocations` pins at zero for this path
    /// (#3987). Switching is a change to that contract, so it is not made here.
    ///
    /// Mesh is DESTRUCTURED, as in [`meshes_equal`] and for the same reason: a
    /// field added to `Mesh` fails to compile here until someone decides whether
    /// the instancing key depends on it. A silently omitted field is the defect
    /// (#8287 was exactly that). The excluded fields are excluded on purpose, and
    /// differently from `meshes_equal`: this key is computed PRE-placement, on
    /// the local item mesh, and every frame field is either still at its default
    /// there or is the per-occurrence pose that occurrences of one template are
    /// expected to differ in. Putting any of them in would split groups that must
    /// share a template, which is a silent loss of instancing rather than a wrong
    /// mesh, so they are verified behind the key instead: `group` reconstructs
    /// each occurrence from (template, `rel`) and checks it against its own baked
    /// vertices (#3666).
    #[inline]
    pub(super) fn compute_mesh_hash_full(mesh: &Mesh) -> u128 {
        let Mesh {
            positions,
            normals,
            indices,
            // Per-occurrence pose and frame metadata, not local shape: see the doc.
            rtc_applied: _,
            origin: _,
            instance_meta: _,
            local_bounds: _,
            local_to_world: _,
            welded_in_object_frame: _,
            // Per-TRIANGLE f64 planes, never shipped in a shard; they steer
            // `consolidate_coplanar` upstream of this key, not the buffers it guards.
            plane_tags: _,
        } = mesh;
        use rustc_hash::FxHasher;
        let mut a = FxHasher::default();
        let mut b = FxHasher::default();
        // Decorrelate stream b with a salt prefix (portable; no with_seed dep).
        0x9e37_79b9_7f4a_7c15u64.hash(&mut b);
        for len in [positions.len(), normals.len(), indices.len()] {
            len.hash(&mut a);
            len.hash(&mut b);
        }
        for value in positions.iter().chain(normals) {
            let bits = value.to_bits();
            bits.hash(&mut a);
            bits.hash(&mut b);
        }
        for idx in indices {
            idx.hash(&mut a);
            idx.hash(&mut b);
        }
        ((a.finish() as u128) << 64) | (b.finish() as u128)
    }

    /// Try to get a cached mesh by hash, or cache the provided one.
    /// Returns `Arc<Mesh>` — either the previously cached identical mesh
    /// or a fresh `Arc` wrapping the provided mesh.
    ///
    /// **Collision handling.** The old fast path returned a hash match
    /// without checking equality, on the theory that FxHasher's 64-bit
    /// output collides only ~1 in 2^64. That assumption broke on
    /// schependomlaan.ifc under wasm32 codegen (issue #833): two slabs
    /// with mirrored cross-sections (a 7.43 m × 3 m rectangle in +X+Y
    /// vs −X−Y) hashed to the same value, so the second slab inherited
    /// the first's local mesh and rendered at the wrong location after
    /// placement. The pos/idx sample density is high enough to catch
    /// most "different mesh same hash" cases, but two near-mirror
    /// meshes sharing the same `(0,0,0)` corner and a lot of axis-
    /// aligned vertices apparently land close enough in hasher state
    /// space to collide.
    ///
    /// We now do a full `(positions, indices)` equality check on every
    /// hash hit. On a true match (the common case — repeated geometry
    /// across an N-storey building) we return the cached `Arc`. On a
    /// false positive we return a fresh `Arc` *without* overwriting the
    /// existing entry, so subsequent lookups for the first mesh still
    /// dedupe. The equality check costs one pass over the mesh data,
    /// which is much cheaper than the worst-case repercussions of a
    /// silent collision.
    #[inline]
    pub(super) fn get_or_cache_by_hash(&self, mesh: Mesh) -> Arc<Mesh> {
        let hash = Self::compute_mesh_hash(&mesh);

        {
            let cache = self.geometry_hash_cache.borrow();
            if let Some(cached) = cache.get(&hash) {
                if meshes_equal(cached, &mesh) {
                    return Arc::clone(cached);
                }
                // Hash collision with different content — return a
                // fresh Arc, leave the cache entry alone so other
                // callers of the first mesh keep deduping.
                return Arc::new(mesh);
            }
        }

        let arc_mesh = Arc::new(mesh);
        {
            let mut cache = self.geometry_hash_cache.borrow_mut();
            cache.insert(hash, Arc::clone(&arc_mesh));
        }
        arc_mesh
    }
}

/// Content equality of two meshes for cache-collision disambiguation: every
/// field of [`Mesh`] except the `instance_meta` side-channel, which carries no
/// geometry (see its own doc). The per-vertex buffers compare BIT patterns, the
/// rest by value.
///
/// Both meshes are DESTRUCTURED rather than field-accessed, so a field added to
/// `Mesh` fails to compile here until someone decides whether cache identity
/// depends on it. A field silently left out is the defect this guards against.
/// `normals` were omitted on the premise that they follow from `positions`, and
/// they do not: a processor derives them in f64 from the source coordinates and
/// narrows the result independently, so a source difference below the f32
/// position ULP disappears from `positions` while surviving in the near-zero
/// components of a normalized direction. Two rectangular openings authored at
/// the same size, one ring coordinate at `0.7` and the other at
/// `0.699999999999999`, are that case: identical f32 positions and indices,
/// side-wall normals differing in the last bits. Serving one for the other put
/// a neighbour's normals on an element, and which neighbour won depended on the
/// order the cache happened to be filled in, so the same file did not mesh to
/// the same bytes twice (#8276).
///
/// Bit patterns for those buffers, because `f32::eq` holds for `0.0` and
/// `-0.0`, whose bits differ, and the buffers ship to the consumer as bytes. A
/// signed zero is the same difference one exponent further down: a normalized
/// direction whose component underflows to zero takes the sign of the
/// numerator. `compute_mesh_hash` reads positions and indices only, so such a
/// pair collides on the key with nothing behind it. Bitwise also makes two
/// identical NaN buffers equal where `f32::eq` called them different, which is
/// the right answer for a cache keyed on content.
///
/// Value equality for the rest, on purpose: `rtc_applied`, `origin`,
/// `local_bounds` and `local_to_world` are frame metadata, read as quantities
/// rather than shipped as bytes, and `-0.0` is the same origin as `0.0`. They
/// belong in the key for the reason #5698 gives: equal positions under
/// different frames are different geometry, and a rebased mesh must never be
/// served for an unshifted one. `plane_tags` hold f64 planes, so they carry a
/// smaller source difference still, and they steer `consolidate_coplanar`'s
/// plane buckets, where a swapped array changes a later cut (#5012).
///
/// Cheap fields and all three lengths go first, so a shape mismatch never
/// reaches the buffer data. Each compare does check its own length, but only
/// after the compares ahead of it have already walked their buffers.
#[inline]
fn meshes_equal(a: &Mesh, b: &Mesh) -> bool {
    let Mesh {
        positions,
        normals,
        indices,
        rtc_applied,
        origin,
        instance_meta: _,
        local_bounds,
        local_to_world,
        welded_in_object_frame,
        plane_tags,
    } = a;
    *rtc_applied == b.rtc_applied
        && *welded_in_object_frame == b.welded_in_object_frame
        && *origin == b.origin
        && *local_bounds == b.local_bounds
        && *local_to_world == b.local_to_world
        && positions.len() == b.positions.len()
        && normals.len() == b.normals.len()
        && indices.len() == b.indices.len()
        && f32_bits_eq(positions, &b.positions)
        && f32_bits_eq(normals, &b.normals)
        && *indices == b.indices
        && *plane_tags == b.plane_tags
}

/// Bitwise equality of two f32 buffers. See [`meshes_equal`] for why the
/// per-vertex buffers compare bits rather than values. The length is checked
/// here and not left to the caller: `zip` stops at the shorter side, which
/// would read a prefix match as equality.
#[inline]
fn f32_bits_eq(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
}

impl GeometryRouter {
    /// Content key over an element's geometry ITEMS only: the sorted multiset
    /// of the item signatures across all of its representations, or `None`
    /// without items. Unlike [`Self::geometry_routing_key`] it ignores the
    /// representation wrappers (identifiers, contexts, per-element
    /// `IfcShapeRepresentation` records), so identical solids exported with
    /// per-element wrappers share a key. Meshing-free; reuses the same memo.
    /// The global instance plan counts these keys model-wide.
    pub fn geometry_item_key(&self, element: &ifc_lite_core::DecodedEntity, decoder: &mut ifc_lite_core::EntityDecoder) -> Option<u128> {
        use crate::representation::structural::{pds_representation_ids, product_shape_id, rep_item_ids};
        let shape = decoder.decode_by_id(product_shape_id(element)?).ok()?;
        let mut memo = self.content_sig_memo.borrow_mut();
        let mut refused = self.content_hash_oversized_ref_drops.borrow_mut();
        let mut signatures: Vec<u128> = Vec::new();
        for rep_id in pds_representation_ids(&shape) {
            let Ok(rep) = decoder.decode_by_id(rep_id) else { continue };
            let items: Vec<u32> = rep_item_ids(&rep).collect();
            for item in items {
                signatures.push(super::content_hash::item_signature(decoder, item, &mut memo, &mut refused));
            }
        }
        drop((memo, refused));
        fold_item_signatures(signatures)
    }

    /// [`Self::geometry_item_key`] for the product `id` whose raw STEP record
    /// is `raw`, read without decoding the product, its shape or its
    /// representations: the references are read from their raw records, and
    /// only the item signatures are hashed. Decoding those three records was
    /// most of the key's cost (native, 200k mapped items: 2.9 µs per product
    /// decoded against 0.6 µs for the raw routing key). Any record the raw
    /// readers do not settle (a `$` or non-reference member, a dangling
    /// reference, trivia the strict list reader refuses) falls back to the
    /// decoded path, so the key is the decoded key whenever the decoder
    /// reads every record.
    pub fn geometry_item_key_from_bytes(&self, id: u32, raw: &[u8], decoder: &mut ifc_lite_core::EntityDecoder) -> Option<u128> {
        if let Some(key) = self.geometry_item_key_raw(raw, decoder) {
            return key;
        }
        let element = decoder.decode_by_id(id).ok()?;
        self.geometry_item_key(&element, decoder)
    }

    /// The raw half of [`Self::geometry_item_key_from_bytes`]: `None` when a
    /// record needs the decoded path, else the key (`Some(None)` without items).
    fn geometry_item_key_raw(&self, raw: &[u8], decoder: &mut ifc_lite_core::EntityDecoder) -> Option<Option<u128>> {
        use ifc_lite_core::{parser::StepRecord, slot};
        let (product, at) = (StepRecord::parse(raw)?, slot::IfcProduct::REPRESENTATION.index());
        if product.attr(at)? == b"$" {
            return Some(None); // no shape: no key, as decoded
        }
        let shape_id = product.ref_at(at)?;
        let (mut rep_ids, mut item_ids) = (Vec::new(), Vec::new());
        StepRecord::parse(decoder.get_raw_bytes(shape_id)?)?
            .ref_list_at(slot::IfcProductDefinitionShape::REPRESENTATIONS.index(), &mut rep_ids)?;
        let mut items_by_rep = Vec::with_capacity(rep_ids.len());
        for &rep_id in &rep_ids {
            StepRecord::parse(decoder.get_raw_bytes(rep_id)?)?
                .ref_list_at(slot::IfcRepresentation::ITEMS.index(), &mut item_ids)?;
            items_by_rep.extend_from_slice(&item_ids);
        }
        let mut memo = self.content_sig_memo.borrow_mut();
        let mut refused = self.content_hash_oversized_ref_drops.borrow_mut();
        let signatures = items_by_rep
            .into_iter()
            .map(|item| super::content_hash::item_signature(decoder, item, &mut memo, &mut refused))
            .collect();
        Some(fold_item_signatures(signatures))
    }
}

/// The item key of an element's item signatures: their sorted multiset folded
/// into one hash, or `None` without items.
fn fold_item_signatures(mut signatures: Vec<u128>) -> Option<u128> {
    if signatures.is_empty() {
        return None;
    }
    signatures.sort_unstable();
    let mix = super::content_hash::fold;
    Some(signatures.into_iter().fold(mix(0, 0x17E3_C0DE), |h, s| mix(mix(h, s as u64), (s >> 64) as u64)))
}

#[cfg(test)]
#[path = "caching_tests.rs"]
mod tests;
