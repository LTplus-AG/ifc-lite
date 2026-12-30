// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native unit tests for `mesh.rs` / `mesh_fingerprint.rs`. The `js_sys`
//! typed-array GETTERS need a JS environment, so these exercise the backing
//! buffers directly — which is where the contract that matters lives: the five
//! geometry-diff arrays are read by index, so any length skew mis-attributes
//! every entry after it.

use super::{GeometryFingerprint, MeshCollection, MeshDataJs};
use ifc_lite_geometry::Mesh;

/// Native read access for `api` tests, beside `MeshCollection::test_meshes`.
impl MeshCollection {
    /// Y-up vertex normals of each mesh, in `test_meshes` order (#14582).
    pub(crate) fn test_normals(&self) -> impl Iterator<Item = &[f32]> {
        self.meshes.iter().map(|m| m.normals.as_slice())
    }
}

fn fp(express_id: u32, hash: u64, aabb: Option<[f64; 6]>) -> GeometryFingerprint {
    GeometryFingerprint {
        express_id,
        hash,
        aabb,
        volume: None,
        closure_bits: 0,
    }
}

#[test]
fn geometry_diff_arrays_stay_index_parallel() {
    let mut c = MeshCollection::new();
    c.push_geometry_hash(fp(7, 111, Some([0.0, 1.0, 2.0, 3.0, 4.0, 5.0])));
    c.push_geometry_hash(fp(9, 222, Some([-1.0, -2.0, -3.0, 10.0, 20.0, 30.0])));

    assert_eq!(c.geometry_hash_ids, vec![7, 9]);
    assert_eq!(c.geometry_hash_values, vec![111, 222]);
    assert_eq!(c.geometry_aabb_values.len(), 2 * 6);
    assert_eq!(&c.geometry_aabb_values[6..], &[-1.0, -2.0, -3.0, 10.0, 20.0, 30.0]);
    assert_eq!(c.geometry_volume_values.len(), 2, "one volume slot per id");
    assert_eq!(c.geometry_closure_flags.len(), 2, "one flag byte per id");
}

/// A hash with no box must still occupy its six slots. Shortening the array
/// instead would silently shift every LATER entity's box onto the wrong id —
/// the failure mode is wrong answers, not a crash, so it is pinned here.
#[test]
fn a_missing_box_reserves_its_slots_instead_of_shifting_the_array() {
    let mut c = MeshCollection::new();
    c.push_geometry_hash(fp(1, 10, None));
    c.push_geometry_hash(fp(2, 20, Some([1.0, 2.0, 3.0, 4.0, 5.0, 6.0])));

    assert_eq!(c.geometry_aabb_values.len(), 12, "one 6-slot span per id");
    assert!(
        c.geometry_aabb_values[..6].iter().all(|v| v.is_nan()),
        "the absent box must read as NaN, not as a box at the origin"
    );
    assert_eq!(&c.geometry_aabb_values[6..], &[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
}

/// The same rule for the volume, which is absent far more often than the box is
/// (most entities are not a provably closed single solid). A zero would read as
/// "this element encloses nothing", which is a claim; NaN is the absence of one.
#[test]
fn an_absent_volume_is_nan_not_zero_and_keeps_its_slot() {
    let mut c = MeshCollection::new();
    c.push_geometry_hash(GeometryFingerprint {
        express_id: 1,
        hash: 10,
        aabb: Some([0.0; 6]),
        volume: None,
        closure_bits: 0b0111,
    });
    c.push_geometry_hash(GeometryFingerprint {
        express_id: 2,
        hash: 20,
        aabb: Some([0.0; 6]),
        volume: Some(2.5),
        closure_bits: 0b1111,
    });

    assert_eq!(c.geometry_volume_values.len(), 2, "one slot per id, always");
    assert!(
        c.geometry_volume_values[0].is_nan(),
        "an absent volume must be NaN — 0.0 would assert that the element encloses nothing"
    );
    assert_eq!(c.geometry_volume_values[1], 2.5);
    assert_eq!(
        c.geometry_closure_flags,
        vec![0b0111, 0b1111],
        "the flags say WHICH clause refused, so they must survive verbatim"
    );
}

/// Every constructor starts empty, so a collection that never hashed exposes no
/// stale spans.
#[test]
fn constructors_start_with_no_geometry_diff_data() {
    for c in [
        MeshCollection::new(),
        MeshCollection::with_capacity(4),
        MeshCollection::from_vec(Vec::new()),
    ] {
        assert!(c.geometry_hash_ids.is_empty());
        assert!(c.geometry_hash_values.is_empty());
        assert!(c.geometry_aabb_values.is_empty());
        assert!(c.geometry_volume_values.is_empty());
        assert!(c.geometry_closure_flags.is_empty());
    }
}

/// `Clone` is how a batch hands its results on; every parallel array must ride
/// with the ids rather than being dropped.
#[test]
fn clone_carries_every_parallel_array() {
    let mut c = MeshCollection::new();
    c.push_geometry_hash(GeometryFingerprint {
        express_id: 5,
        hash: 55,
        aabb: Some([0.5; 6]),
        volume: Some(7.25),
        closure_bits: 0b1111,
    });
    let cloned = c.clone();
    assert_eq!(cloned.geometry_hash_ids, vec![5]);
    assert_eq!(cloned.geometry_aabb_values, vec![0.5; 6]);
    assert_eq!(cloned.geometry_volume_values, vec![7.25]);
    assert_eq!(cloned.geometry_closure_flags, vec![0b1111]);
}

/// #4056: a proper rotation preserves index order, including an incomplete tail.
#[test]
fn issue_4056_rotation_preserves_indices_and_incomplete_tail() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    mesh.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    mesh.indices = vec![0, 1, 2, 1];
    let md = MeshDataJs::new(1, "IfcWall".to_string(), mesh, [1.0; 4]);
    assert_eq!(md.indices, vec![0, 1, 2, 1]);
    let p = &md.positions;
    let u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]];
    let v = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    let cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let dot: f32 = cross.iter().zip(&md.normals).map(|(a, b)| a * b).sum();
    assert!(dot > 0.0, "The rotated face must retain its outward normal");
}

/// `MeshDataJs::new` converts IFC Z-up to WebGL Y-up: new_y = old_z,
/// new_z = -old_y, for both positions and normals.
#[test]
fn new_converts_zup_to_yup_for_positions_and_normals() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![1.0, 2.0, 3.0];
    mesh.normals = vec![0.0, 1.0, 0.0];
    mesh.indices = vec![0, 0, 0];

    let md = MeshDataJs::new(1, "IfcWall".to_string(), mesh, [1.0, 1.0, 1.0, 1.0]);

    assert_eq!(md.positions, vec![1.0, 3.0, -2.0]);
    assert_eq!(md.normals, vec![0.0, 0.0, -1.0]);
}

/// `MeshDataJs::new` must apply the SAME IFC Z-up -> WebGL Y-up swap to
/// `origin`, `local_bounds` and `local_to_world` as it does to `positions`
/// (issue #1474). Nothing previously pinned this: a mutation dropping any of
/// the three swaps (origin left un-swapped, local_bounds passed through
/// unconverted, local_to_world left un-conjugated) survived the full suite —
/// `world = origin + position` would then mix axes and every consumer of
/// `localBounds`/`localToWorld` would receive IFC-frame data in a Y-up scene
/// (mirrored / displaced local-frame geometry).
#[test]
fn new_converts_origin_local_bounds_and_local_to_world_to_yup() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0];
    mesh.normals = vec![0.0, 0.0, 1.0];
    mesh.indices = vec![0, 0, 0];
    // origin: IFC (x,y,z) -> Y-up (x,z,-y)
    mesh.origin = [10.0, 20.0, 30.0];
    // local_bounds: [minx,miny,minz,maxx,maxy,maxz], IFC frame
    mesh.local_bounds = Some([1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
    // local_to_world: a 90° rotation about Z plus a translation.
    //
    // The rotation block must be NON-IDENTITY and NON-SYMMETRIC, and both
    // properties are load-bearing:
    //
    //   * identity rotation makes `S·M·Sᵀ` and `S·M` produce the SAME
    //     translation column, so a translation-only assertion cannot tell
    //     them apart — dropping the right factor leaves every rotated
    //     placement wrong by a factor of `Sᵀ` while the test stays green;
    //   * a SYMMETRIC rotation makes `S·M·Sᵀ` and `Sᵀ·M·S` identical, which
    //     would trade one blind spot for another.
    //
    // 90° about Z is the smallest fixture with neither property.
    #[rustfmt::skip]
    let m = [
        0.0, -1.0, 0.0, 100.0,
        1.0,  0.0, 0.0, 200.0,
        0.0,  0.0, 1.0, 300.0,
        0.0,  0.0, 0.0, 1.0,
    ];
    mesh.local_to_world = Some(m);

    let md = MeshDataJs::new(1, "IfcWall".to_string(), mesh, [1.0, 1.0, 1.0, 1.0]);

    // origin: (10, 20, 30) -> (10, 30, -20)
    assert_eq!(md.origin, [10.0, 30.0, -20.0]);

    // local_bounds: min_y/max_y swap-and-negate onto the new Z, per
    // `aabb_zup_to_yup` (NOT a plain per-component swap).
    assert_eq!(
        md.local_bounds,
        Some([1.0, 3.0, -5.0, 4.0, 6.0, -2.0]),
        "local_bounds must go through the AABB-corner swap, not a per-component one"
    );

    // All 16 elements, not just the translation column. Derived by hand from
    // `M' = S·M·Sᵀ` with S: (x,y,z) -> (x,z,-y):
    //
    //   S·R  = [[0,-1,0],[0,0,1],[-1,0,0]]
    //   S·R·Sᵀ = [[0,0,1],[0,1,0],[-1,0,0]]
    //   S·t  = (100, 300, -200)
    //
    // Each of the four plausible wrong forms produces a DIFFERENT rotation
    // block against this fixture: `M` unconjugated, `S·M`, `M·Sᵀ`, and the
    // reversed `Sᵀ·M·S`. That is what the identity fixture could not do.
    let ltw = md.local_to_world.expect("local_to_world set");
    #[rustfmt::skip]
    let expected = [
         0.0, 0.0, 1.0,  100.0,
         0.0, 1.0, 0.0,  300.0,
        -1.0, 0.0, 0.0, -200.0,
         0.0, 0.0, 0.0,    1.0,
    ];
    assert_eq!(ltw, expected, "local_to_world must be conjugated as S*M*S^T, not merely translated");
}

/// `Default` and `new` must agree on every field `new` does not derive from its
/// arguments. Pinned because the two are separate constructors and the derive
/// would have disagreed silently: `#[derive(Default)]` gives `false` for the
/// texture repeat flags while `new` sets them `true`, so a `default()` plus
/// setters would clamp a texture that should tile. Review caught that; this
/// stops it coming back as a derive.
#[test]
fn default_agrees_with_new_on_the_fields_new_does_not_take() {
    let from_new = MeshDataJs::new(1, "IfcWall".to_string(), Mesh::default(), [1.0, 1.0, 1.0, 1.0]);
    let d = MeshDataJs::default();

    assert_eq!(
        d.texture_repeat_s(), from_new.texture_repeat_s(),
        "Default and new disagree on textureRepeatS; a default()-built mesh would clamp",
    );
    assert_eq!(
        d.texture_repeat_t(), from_new.texture_repeat_t(),
        "Default and new disagree on textureRepeatT",
    );
    assert_eq!(d.geometry_class(), from_new.geometry_class());
    assert_eq!(d.geometry_item_id(), from_new.geometry_item_id());
    assert_eq!(d.material_id(), from_new.material_id());
    assert_eq!(d.texture_id(), from_new.texture_id());
    assert_eq!(d.has_texture(), from_new.has_texture());
    // The rest of the fields `new` does not take. Enumerated rather than
    // derived because there is no reflection here, so adding a field means
    // adding a line: an earlier version named seven getters and a divergent
    // eighth would have passed.
    //
    // `uvs` and `texture_rgba` are deliberately absent: their getters build
    // `js_sys` typed arrays, which panic outside a JS runtime, and this test
    // runs on the NATIVE host as part of `cargo test --workspace`. Both are
    // plain `Vec` fields that `Default` and `new` leave empty.
    assert_eq!(d.texture_width(), from_new.texture_width());
    assert_eq!(d.texture_height(), from_new.texture_height());
    assert_eq!(d.texture_url(), from_new.texture_url());
    assert_eq!(d.shading_color().is_none(), from_new.shading_color().is_none());
    assert_eq!(d.metallic(), from_new.metallic());
    assert_eq!(d.roughness(), from_new.roughness());
    assert_eq!(d.local_bounds().is_none(), from_new.local_bounds().is_none());
    assert_eq!(d.local_to_world().is_none(), from_new.local_to_world().is_none());
}

/// #4643 (threshold lowered to 1 km by #4934): the pre-pass re-bases a model
/// whose bbox corner is past the gate on the bbox centre, which can itself be
/// inside the gate, and `produce_batch` stores that offset on the
/// collection. `hasRtcOffset` must report it, or JS reads a non-zero
/// `rtcOffsetX` beside `hasRtcOffset() == false`. Restoring the
/// gate-comparison test on the anchor's own magnitude fails the second
/// assertion.
#[test]
fn has_rtc_offset_reports_any_applied_offset() {
    let mut c = MeshCollection::new();
    assert!(!c.has_rtc_offset(), "no offset set");
    c.set_rtc_offset(850.0, 0.0, 0.0);
    assert!(c.has_rtc_offset(), "a sub-gate bbox-centre anchor was applied");
    c.set_rtc_offset(0.0, 0.0, -2_600_000.0);
    assert!(c.has_rtc_offset());
}
