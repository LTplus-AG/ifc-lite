// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::SourceHygiene;
use crate::Mesh;

#[path = "processing_hygiene_small_part_tests.rs"]
mod small_part;

// Analytic triangular prism with a collinear point in each cap boundary. The
// zero-area cap ears join one long edge to two short side-wall edges (#7292).
fn collinear_cap_prism(apex_offset: f32, copied_cap_edge: bool) -> Mesh {
    let bottom = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, apex_offset, 0.0], [0.5, 1.0, 0.0]];
    let top = bottom.map(|p| [p[0], p[1], 1.0]);
    let mut mesh = Mesh::new();
    mesh.positions.extend(bottom.into_iter().flatten());
    mesh.positions.extend(top.into_iter().flatten());
    for normal in [[0.0, 0.0, -1.0], [0.0, 0.0, 1.0]] {
        for _ in 0..4 { mesh.normals.extend(normal); }
    }
    mesh.indices.extend([0, 1, 2, 1, 0, 3, 5, 4, 6, 4, 5, 7]);
    for (a, b, normal) in [(0, 2, [0.0, -1.0, 0.0]), (2, 1, [0.0, -1.0, 0.0]),
        (1, 3, [1.0, 0.5, 0.0]), (3, 0, [-1.0, 0.5, 0.0])] {
        let base = mesh.vertex_count() as u32;
        for point in [bottom[a], bottom[b], top[b], top[a]] {
            mesh.positions.extend(point); mesh.normals.extend(normal);
        }
        mesh.indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    if copied_cap_edge {
        // Coordinate-identical edge on different indices: a repair could need
        // another face's attributes, so ExactIndexed must refuse it.
        for slot in [3, 4, 9, 10] {
            let old = mesh.indices[slot] as usize * 3;
            let point = [mesh.positions[old], mesh.positions[old + 1], mesh.positions[old + 2]];
            let normal = [mesh.normals[old], mesh.normals[old + 1], mesh.normals[old + 2]];
            let index = mesh.vertex_count() as u32;
            mesh.positions.extend(point); mesh.normals.extend(normal); mesh.indices[slot] = index;
        }
    }
    mesh
}

fn array_bits(values: &[f32]) -> Vec<u32> { values.iter().map(|v| v.to_bits()).collect() }

#[test]
fn issue_7292_boolean_operand_preserves_exact_collinear_cap_subdivision() {
    let mut mesh = collinear_cap_prism(0.0, false);
    let positions = array_bits(&mesh.positions); let normals = array_bits(&mesh.normals);
    let mut legacy = mesh.clone(); legacy.clean_degenerate();
    assert!(!crate::exact_topology::strict_closed_mesh(&legacy), "legacy removal opens the boundary");
    SourceHygiene::BooleanOperand.apply(&mut mesh);
    assert!(crate::exact_topology::strict_closed_mesh(&mesh), "positive triangles pair every exact edge");
    assert_eq!(array_bits(&mesh.positions), positions, "reuse existing cap indices; no position append/move");
    assert_eq!(array_bits(&mesh.normals), normals, "parallel vertex buffers retain their index domain");
    assert_eq!(mesh.indices.len(), 36, "two zero-area ears removed, two neighbours split");
}

#[test]
fn issue_7292_boolean_operand_nonzero_thin_faces_keep_legacy_cleanup() {
    let mut mesh = collinear_cap_prism(2.0f32.powi(-20), false);
    let mut legacy = mesh.clone(); legacy.clean_degenerate();
    let positions = array_bits(&mesh.positions); let normals = array_bits(&mesh.normals);
    SourceHygiene::BooleanOperand.apply(&mut mesh);
    assert_eq!(mesh.indices, legacy.indices, "positive-area sub-grid faces get no exact-only repair");
    assert_eq!(array_bits(&mesh.positions), positions); assert_eq!(array_bits(&mesh.normals), normals);
}

#[test]
fn issue_7292_boolean_operand_refuses_coordinate_only_other_face_apex() {
    let mut mesh = collinear_cap_prism(0.0, true);
    let mut legacy = mesh.clone(); legacy.clean_degenerate();
    let positions = array_bits(&mesh.positions); let normals = array_bits(&mesh.normals);
    SourceHygiene::BooleanOperand.apply(&mut mesh);
    assert_eq!(mesh.indices, legacy.indices, "different edge indices cannot borrow or append another face's apex");
    assert_eq!(array_bits(&mesh.positions), positions); assert_eq!(array_bits(&mesh.normals), normals);
}

/// Two closed solids back to back share the long edge of a cap ear, and the
/// mirrored one spells it `-0.0`. `mirrored_x` is where its cap point sits on
/// that edge; the first solid's is at 0.5. Each cap can be split at its own
/// apex, so the pair must be repaired exactly as each solid is on its own.
fn assert_pair_is_repaired_like_each_solid_alone(hygiene: SourceHygiene, mirrored_x: f32) {
    let first = collinear_cap_prism(0.0, false);
    let mut mirrored = first.clone();
    for p in mirrored.positions.chunks_exact_mut(3) {
        if p[0] == 0.5 && p[1] == 0.0 {
            p[0] = mirrored_x;
        }
    }
    for buffer in [&mut mirrored.positions, &mut mirrored.normals] {
        for v in buffer.chunks_exact_mut(3) {
            v[1] = -v[1];
        }
    }
    for t in mirrored.indices.chunks_exact_mut(3) {
        t.swap(1, 2);
    }
    assert_eq!(mirrored.positions[1].to_bits(), (-0.0f32).to_bits(), "premise: the other spelling");

    let offset = first.vertex_count() as u32;
    let mut pair = first.clone();
    pair.positions.extend_from_slice(&mirrored.positions);
    pair.normals.extend_from_slice(&mirrored.normals);
    pair.indices.extend(mirrored.indices.iter().map(|i| i + offset));

    let mut expected = Vec::new();
    for (mut solid, offset) in [(first, 0), (mirrored, offset)] {
        hygiene.apply(&mut solid);
        assert!(crate::exact_topology::strict_closed_mesh(&solid), "control: each solid alone is repaired");
        expected.extend(solid.indices.iter().map(|i| i + offset));
    }
    let positions = array_bits(&pair.positions);
    hygiene.apply(&mut pair);
    assert_eq!(
        array_bits(&pair.positions),
        positions,
        "no vertex appended or moved"
    );
    assert_eq!(pair.indices, expected, "both solids stay closed");
}

#[test]
fn boolean_operand_repairs_both_faces_on_an_edge_spelled_with_either_zero_14122() {
    assert_pair_is_repaired_like_each_solid_alone(SourceHygiene::BooleanOperand, 0.5);
}

/// The output repair may add vertices, so it could split both solids at both
/// cap points and open each of them.
#[test]
fn watertight_keeps_each_solids_own_apex_on_an_edge_spelled_with_either_zero_14122() {
    assert_pair_is_repaired_like_each_solid_alone(SourceHygiene::Watertight, 0.25);
}

/// A closed prism on the edge (0,0)-(1,0) with cap points at `xs`, a zero-area
/// cap ear per entry of `ears`, and its far corner at `far`. The four rings of
/// vertices are bottom cap, top cap, wall bottom, wall top; `minus(ring, i)`
/// says which of the edge's vertices spell `y` as `-0.0`.
fn prism_on_edge(
    xs: &[f32],
    ears: &[[u32; 3]],
    far: [f32; 2],
    minus: impl Fn(u32, u32) -> bool,
) -> Mesh {
    let n = xs.len() as u32 + 3;
    let mut mesh = Mesh::new();
    for ring in 0..4 {
        for (i, x) in [0.0, 1.0].iter().chain(xs).enumerate() {
            let y = if minus(ring, i as u32) { -0.0 } else { 0.0 };
            mesh.positions.extend([*x, y, (ring % 2) as f32]);
        }
        mesh.positions.extend([far[0], far[1], (ring % 2) as f32]);
    }
    mesh.normals = [0.0, 0.0, 1.0].repeat(4 * n as usize);
    for [a, b, c] in std::iter::once([1, 0, n - 1]).chain(ears.iter().copied()) {
        mesh.indices.extend([a, b, c, b + n, a + n, c + n]);
    }
    let mut outline: Vec<u32> = (2..n - 1).collect();
    outline.sort_by(|a, b| xs[*a as usize - 2].total_cmp(&xs[*b as usize - 2]));
    outline.insert(0, 0);
    outline.extend([1, n - 1]);
    for (k, a) in outline.iter().enumerate() {
        let (a, b) = (a + 2 * n, outline[(k + 1) % outline.len()] + 2 * n);
        mesh.indices.extend([a, b, b + n, a, b + n, a + n]);
    }
    if far[1] < 0.0 {
        for t in mesh.indices.chunks_exact_mut(3) {
            t.swap(1, 2);
        }
    }
    mesh
}

/// Every solid is closed after its own repair. Repair them as one element and
/// each must still be closed. Returns how many vertices that repair added.
fn assert_solids_stay_closed_together(what: &str, solids: &[Mesh]) -> usize {
    let mut all = Mesh::new();
    let mut ranges = Vec::new();
    for solid in solids {
        let mut alone = solid.clone();
        SourceHygiene::Watertight.apply(&mut alone);
        assert!(
            crate::exact_topology::strict_closed_mesh(&alone),
            "control: {what}"
        );
        let offset = all.vertex_count() as u32;
        all.positions.extend_from_slice(&solid.positions);
        all.normals.extend_from_slice(&solid.normals);
        all.indices.extend(solid.indices.iter().map(|i| i + offset));
        ranges.push(offset..all.vertex_count() as u32);
    }
    let vertices = all.vertex_count();
    SourceHygiene::Watertight.apply(&mut all);
    for (k, range) in ranges.iter().enumerate() {
        // A piece keeps a corner of the triangle it was cut from.
        let mut solid = all.clone();
        solid.indices = all
            .indices
            .chunks_exact(3)
            .filter(|t| t.iter().any(|i| range.contains(i)))
            .flatten()
            .copied()
            .collect();
        assert!(
            crate::exact_topology::strict_closed_mesh(&solid),
            "{what}: solid {k} was opened"
        );
    }
    all.vertex_count() - vertices
}

/// The second solid has no cap point of its own, spells the edge `-0.0`, and
/// its long, low cap triangle cannot be split at the first one's cap point. So
/// its wall must not be split there either. The second case is 15 mm thick with
/// the cap point 1 mm from the corner.
#[test]
fn watertight_leaves_a_neighbour_closed_when_one_of_its_splits_is_refused_14122() {
    for (x, far) in [
        (0.5, [3.0, -4.0 / 65536.0]),
        (1.0 / 1024.0, [9.0, -1.0 / 64.0]),
    ] {
        let first = prism_on_edge(&[x], &[[0, 1, 2]], [0.5, 1.0], |_, _| false);
        let neighbour = prism_on_edge(&[], &[], far, |_, _| true);
        let added = assert_solids_stay_closed_together("refused split", &[first, neighbour]);
        assert_eq!(added, 0, "a refused split leaves no vertex behind");
    }
}

/// Two solids split the edge differently, one spelling it `+0.0` and one
/// `-0.0`. A third one mixes both spellings between its cap and its wall: after
/// the first split, both must still be split at the same points.
#[test]
fn watertight_splits_a_mixed_spelling_solid_alike_on_cap_and_wall_14122() {
    let ears = [[0, 1, 2], [2, 1, 3]];
    let first = prism_on_edge(&[0.5, 0.75], &ears, [0.5, 1.0], |_, _| false);
    let second = prism_on_edge(&[0.5, 0.625], &ears, [0.5, -1.0], |_, _| true);
    let mixed = prism_on_edge(&[], &[], [2.0, 0.5], |ring, i| (i == 0) == (ring < 2));
    assert_solids_stay_closed_together("mixed spelling", &[first, second, mixed]);
}

#[test]
fn issue_7292_boolean_operand_open_invalid_and_nonfinite_keep_legacy_cleanup() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0,0.0,0.0, 1.0,0.0,0.0, 0.5,0.0,0.0, 0.0,1.0,0.0, f32::NAN,0.0,0.0];
    mesh.normals = vec![0.0; mesh.positions.len()];
    mesh.indices = vec![0,1,2, 0,2,3, 0,1,999, 0,0,1, 0,1,4];
    let mut legacy = mesh.clone(); legacy.clean_degenerate();
    let positions = array_bits(&mesh.positions); let normals = array_bits(&mesh.normals);
    SourceHygiene::BooleanOperand.apply(&mut mesh);
    assert_eq!(mesh.indices, legacy.indices, "no fabricated closure or malformed-input exception");
    assert_eq!(array_bits(&mesh.positions), positions); assert_eq!(array_bits(&mesh.normals), normals);
    assert!(mesh.positions.iter().any(|v| !v.is_finite()), "legacy leaves nonfinite handling upstream");
}

#[test]
fn issue_7292_index_only_and_preserved_face_order_keep_legacy_indices() {
    let original = collinear_cap_prism(0.0, false);
    let mut legacy = original.clone(); legacy.clean_degenerate();
    let mut textured = original.clone(); SourceHygiene::IndexOnly.apply(&mut textured);
    assert_eq!(textured.indices, legacy.indices, "textured IndexOnly keeps its existing face-index contract");
    let router = super::GeometryRouter::new();
    router.set_preserve_triangle_order(true);
    let mut ordered = original;
    SourceHygiene::BooleanOperand.for_router(&router).apply(&mut ordered);
    assert_eq!(ordered.indices, legacy.indices, "IfcIndexedColourMap's source-face order forbids inserted triangles");
    assert_eq!(array_bits(&ordered.positions), array_bits(&legacy.positions));
    assert_eq!(array_bits(&ordered.normals), array_bits(&legacy.normals));
}

// #7292 / review4302494068: test the real alternate router boundary, not only
// SourceHygiene::apply. The registered analytic producer supplies the same
// closed prism invariant as above; the router must perform the cleanup itself.
struct CapSeamProducer7292;
impl crate::GeometryProcessor for CapSeamProducer7292 {
    fn process(&self, _entity: &ifc_lite_core::DecodedEntity,
        _decoder: &mut ifc_lite_core::EntityDecoder, _schema: &ifc_lite_core::IfcSchema,
        _quality: crate::TessellationQuality) -> crate::Result<Mesh> {
        Ok(collinear_cap_prism(0.0, false))
    }
    fn supported_types(&self) -> Vec<ifc_lite_core::IfcType> {
        vec![ifc_lite_core::IfcType::IfcBlock]
    }
}
const CAP_SEAM_OPENING_7292: &str = "
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#10=IFCBLOCK(#2,1.,1.,1.);
#11=IFCSHAPEREPRESENTATION(#4,'Body','CSG',(#10));
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#11));
#20=IFCOPENINGELEMENT('0000000000000000000001',$,'Opening',$,$,#3,#12,$,.OPENING.);
";

#[test]
fn issue_7292_per_item_opening_applies_boolean_operand_hygiene() {
    let mut decoder = ifc_lite_core::EntityDecoder::new(CAP_SEAM_OPENING_7292);
    let opening = decoder.decode_by_id(20).unwrap();
    let mut router = super::GeometryRouter::new();
    router.register(Box::new(CapSeamProducer7292));
    let ordinary = router.process_element_parts_with_hygiene(
        &opening, &mut decoder, SourceHygiene::BooleanOperand).unwrap();
    assert_eq!(ordinary.len(), 1);
    assert!(crate::exact_topology::strict_closed_mesh(&ordinary[0]),
        "positive control: the common operand boundary repairs this source cap");
    let per_item = router.get_opening_item_meshes_world(&opening, &mut decoder).unwrap();
    assert_eq!(per_item.len(), 1);
    assert!(crate::exact_topology::strict_closed_mesh(&per_item[0]),
        "the item-bounds classification route must not bypass the same cap repair");
    assert_eq!(per_item[0].triangle_count(), ordinary[0].triangle_count());
    assert_eq!(oriented_surface_bits_7292(&per_item[0]), oriented_surface_bits_7292(&ordinary[0]),
        "canonical welding may renumber vertices but must preserve every oriented physical triangle");
    for mesh in [&per_item[0], &ordinary[0]] {
        let volume: f64 = mesh.indices.chunks_exact(3).map(|tri| {
            let [a,b,c] = [tri[0],tri[1],tri[2]].map(|index| {
                let i = index as usize * 3;
                [mesh.positions[i] as f64, mesh.positions[i+1] as f64, mesh.positions[i+2] as f64]
            });
            crate::math::v3::dot(a, crate::math::v3::cross(b,c)) / 6.0
        }).sum();
        assert!((volume.abs() - 0.5).abs() < 1e-12,
            "unit-height prism with triangular base area 1/2 retains its analytic volume");
    }
}

fn oriented_surface_bits_7292(mesh: &Mesh) -> Vec<[[u32; 3]; 3]> {
    let mut triangles: Vec<_> = mesh.indices.chunks_exact(3).map(|tri| {
        let p = [tri[0],tri[1],tri[2]].map(|index| {
            let i = index as usize * 3;
            [mesh.positions[i].to_bits(),mesh.positions[i+1].to_bits(),mesh.positions[i+2].to_bits()]
        });
        [p, [p[1],p[2],p[0]], [p[2],p[0],p[1]]].into_iter().min().unwrap()
    }).collect();
    triangles.sort_unstable();
    triangles
}

#[test]
fn issue_7292_per_item_opening_honors_preserved_face_order() {
    let mut decoder = ifc_lite_core::EntityDecoder::new(CAP_SEAM_OPENING_7292);
    let opening = decoder.decode_by_id(20).unwrap();
    let mut router = super::GeometryRouter::new();
    router.register(Box::new(CapSeamProducer7292));
    router.set_preserve_triangle_order(true);
    let per_item = router.get_opening_item_meshes_world(&opening, &mut decoder).unwrap();
    assert_eq!(per_item.len(), 1);
    let mut legacy = collinear_cap_prism(0.0, false);
    legacy.clean_degenerate();
    assert_eq!(per_item[0].indices, legacy.indices,
        "face-ordered consumers retain the existing index-only policy");
    assert_eq!(array_bits(&per_item[0].positions), array_bits(&legacy.positions));
}

// #7292 / review4302494068: cleanup can leave vertices but remove every face.
// A rejected degenerate item must not occupy a stored per-item cutter slot.
struct MixedCapSeamProducer7292;
impl crate::GeometryProcessor for MixedCapSeamProducer7292 {
    fn process(&self, entity: &ifc_lite_core::DecodedEntity,
        _decoder: &mut ifc_lite_core::EntityDecoder, _schema: &ifc_lite_core::IfcSchema,
        _quality: crate::TessellationQuality) -> crate::Result<Mesh> {
        if entity.id == 10 { return Ok(collinear_cap_prism(0.0, false)); }
        let mut mesh = Mesh::new();
        mesh.positions = vec![4.0,0.0,0.0, 5.0,0.0,0.0, 6.0,0.0,0.0];
        mesh.normals = vec![0.0; 9];
        mesh.indices = vec![0,1,2];
        Ok(mesh)
    }
    fn supported_types(&self) -> Vec<ifc_lite_core::IfcType> {
        vec![ifc_lite_core::IfcType::IfcBlock]
    }
}

#[test]
fn issue_7292_per_item_opening_omits_cleaned_zero_triangle_items() {
    let source = CAP_SEAM_OPENING_7292
        .replace("#11=", "#13=IFCBLOCK(#2,1.,1.,1.);\n#11=")
        .replace("(#10));", "(#10,#13));");
    for preserve_order in [false, true] {
        let mut decoder = ifc_lite_core::EntityDecoder::new(&source);
        let opening = decoder.decode_by_id(20).unwrap();
        let mut router = super::GeometryRouter::new();
        router.register(Box::new(MixedCapSeamProducer7292));
        router.set_preserve_triangle_order(preserve_order);
        let per_item = router.get_opening_item_meshes_world(&opening, &mut decoder).unwrap();
        assert_eq!(per_item.len(), 1, "zero-area-only sibling supplies no cutter surface");
        assert!(per_item.iter().all(|mesh| mesh.triangle_count() > 0));
        // The valid-only router reference includes normal normalization during
        // placement, as well as the selected source cleanup policy.
        let mut reference_decoder = ifc_lite_core::EntityDecoder::new(CAP_SEAM_OPENING_7292);
        let reference_opening = reference_decoder.decode_by_id(20).unwrap();
        let mut reference_router = super::GeometryRouter::new();
        reference_router.register(Box::new(CapSeamProducer7292));
        reference_router.set_preserve_triangle_order(preserve_order);
        let reference = reference_router.get_opening_item_meshes_world(
            &reference_opening, &mut reference_decoder).unwrap();
        assert_eq!(reference.len(), 1);
        let expected = &reference[0];
        assert_eq!(per_item[0].indices, expected.indices,
            "omitting an empty sibling preserves the valid item's selected cleanup policy");
        assert_eq!(array_bits(&per_item[0].positions), array_bits(&expected.positions));
        assert_eq!(array_bits(&per_item[0].normals), array_bits(&expected.normals));
        if !preserve_order {
            assert!(crate::exact_topology::strict_closed_mesh(&per_item[0]));
        }
    }
}

// #15939. Through the real product walk, the same long face set must stay
// on the reconcile lattice when it is used as a void host or cutter.
#[test]
fn long_face_set_boolean_operands_keep_the_snapped_origin() {
    let source = "#492=IFCBUILDINGELEMENTPROXY('test',$,$,$,$,$,#500,$,$);
        #500=IFCPRODUCTDEFINITIONSHAPE($,$,(#501));
        #501=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#502));
        #502=IFCTRIANGULATEDFACESET(#503,$,.F.,((1,2,3)),$);
        #503=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(800.000025,0.,0.),(0.,1.00001,0.)),$);";
    let mut decoder = ifc_lite_core::EntityDecoder::new(source);
    let host = decoder.decode_by_id(492).unwrap();
    let router = super::GeometryRouter::with_scale_and_local_frame(1., true);
    for hygiene in [SourceHygiene::BooleanOperand, SourceHygiene::IndexOnly] {
        let parts = router.process_element_parts_with_hygiene(&host, &mut decoder, hygiene).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].indices.len(), 3);
        assert_eq!(parts[0].origin, [400., 0.5, 0.]);
    }
}

#[test]
fn watertight_keeps_the_rim_of_a_thin_plate_beside_a_cube_14988() {
    use crate::exact_topology::strict_closed_mesh;
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    for width in [1.0, 8e-6] {
        let mut mesh = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        mesh.merge(&tris_to_mesh(&box_mesh([2.0, 0.0, 0.0], [3.0, width, 4e-6])));
        assert!(strict_closed_mesh(&mesh));
        let mut plain = mesh.clone();
        plain.clean_degenerate_watertight();
        assert!(strict_closed_mesh(&plain));
        if width == 1.0 {
            // The broad caps need their rim, so watertight repair puts it
            // back. Index-only cleanup shows the open edges it would leave.
            assert_eq!(plain.triangle_count(), 24, "the broad caps still need their rim");
            plain.clean_degenerate();
            assert!(!strict_closed_mesh(&plain));
        } else {
            // At 8 µm even the caps are sub-grid. Dropping the entire
            // separate strip opens no edges for watertight repair to see.
            assert_eq!(plain.triangle_count(), 12, "only the cube remains");
        }
        assert!(plain.triangle_count() < 24, "ordinary cleanup drops the rim");

        SourceHygiene::Watertight.apply(&mut mesh);
        assert!(strict_closed_mesh(&mesh));
        assert_eq!(mesh.triangle_count(), 24, "both six-sided solids must survive");
    }
}

#[test]
fn watertight_repairs_a_cap_even_beside_a_wholly_subgrid_strip_14988() {
    use crate::exact_topology::strict_closed_mesh;
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    // The cap apex is just off the long edge. Both ears have positive area
    // and pair exactly, but each should split the neighbouring cap triangle.
    let prism = collinear_cap_prism(-2.0_f32.powi(-20), false);
    assert!(strict_closed_mesh(&prism));
    let mut repaired = prism.clone();
    repaired.clean_degenerate_watertight();
    assert!(!repaired.needs_degenerate_cleanup());
    assert_eq!(repaired.triangle_count(), prism.triangle_count());
    assert_ne!(repaired.indices, prism.indices);

    let strip = tris_to_mesh(&box_mesh([2.0, 0.0, 0.0], [3.0, 8e-6, 4e-6]));
    for beside_strip in [false, true] {
        let mut source = prism.clone();
        let mut expected = repaired.clone();
        if beside_strip {
            source.merge(&strip);
            expected.merge(&strip);
        }
        assert!(strict_closed_mesh(&source));
        SourceHygiene::Watertight.apply(&mut source);
        assert!(strict_closed_mesh(&source));
        assert_eq!(source.triangle_count(), if beside_strip { 24 } else { 12 });
        assert_eq!(source.indices, expected.indices);
        assert_eq!(array_bits(&source.positions), array_bits(&expected.positions));
        assert_eq!(array_bits(&source.normals), array_bits(&expected.normals));
    }
}
