// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Fixture regressions for #4206: structural analysis members must mesh.
//!
//! * **Curve members** (`structural_analysis_curve.ifc`, layer 4): before the
//!   fix `rep_filter::is_body_representation` had no entry for `'Edge'` (the
//!   `RepresentationType` an `IfcStructuralCurveMember`'s
//!   `IfcTopologyRepresentation` carries) and `processor_registry` had no slot
//!   for `IfcEdge`, so every structural curve member meshed to zero triangles
//!   and never appeared in `process_geometry`'s output.
//! * **Exported edge curves** (`generated_structural_edge_curve.ifc`):
//!   curved topology as IfcOpenShell 0.8.3's IFC4 exporter writes it, with a
//!   reversed `IfcOrientedEdge` and a `SameSense = .F.` `IfcEdgeCurve`. The
//!   MPL-2.0 fixture is authored by this project; its generator is
//!   `scripts/fixtures/generate-structural-edge-curve.py`.
//! * **Surface members** (`generated_structural_surface_member.ifc`):
//!   schema-prescribed `IfcFaceSurface` reference topology must survive
//!   routing, triangulate its hole, receive the normal placement/unit
//!   transforms, and become a slab of the member's `Thickness`.
//!
//! Every member mesh is held to the same solid contract: closed (every edge
//! used exactly once each way) and wound outward (positive signed volume),
//! rather than to a vertex count that only restates today's tessellation.

use ifc_lite_core::EntityScanner;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_processing::{process_geometry, MeshData, ProcessingResult};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};

/// Every `type_name` record (UPPERCASE STEP name) whose own text contains
/// `needle`, by express id.
fn ids_of(source: &str, type_name: &str, needle: &str) -> Vec<u32> {
    let mut scanner = EntityScanner::new(source);
    let mut out = Vec::new();
    while let Some((id, ifc_type, start, end)) = scanner.next_entity() {
        if ifc_type == type_name && source[start..end].contains(needle) {
            out.push(id);
        }
    }
    out
}

/// The one `IfcStructuralCurveMember` named `name`.
fn curve_member_id(source: &str, name: &str) -> u32 {
    let ids = ids_of(source, "IFCSTRUCTURALCURVEMEMBER", &format!("'{name}'"));
    assert_eq!(
        ids.len(),
        1,
        "fixture must hold one IfcStructuralCurveMember named {name}"
    );
    ids[0]
}

/// The one mesh of member `id`.
fn member_mesh(result: &ProcessingResult, id: u32) -> &MeshData {
    let meshes: Vec<_> = result
        .meshes
        .iter()
        .filter(|m| m.express_id == id)
        .collect();
    assert_eq!(
        meshes.len(),
        1,
        "member #{id} must produce exactly one mesh"
    );
    meshes[0]
}

fn world_position(mesh: &MeshData, vertex: usize) -> [f64; 3] {
    let b = vertex * 3;
    [0, 1, 2].map(|k| mesh.positions[b + k] as f64 + mesh.origin[k])
}

fn world_vertices(mesh: &MeshData) -> Vec<[f64; 3]> {
    (0..mesh.positions.len() / 3)
        .map(|v| world_position(mesh, v))
        .collect()
}

/// The solid contract: non-empty, every edge used exactly once in each
/// direction (closed, manifold, consistently wound; `-0.0 == +0.0`), and an
/// outward winding (positive volume). Returns the volume.
fn assert_closed_outward(mesh: &MeshData, what: &str) -> f64 {
    assert!(!mesh.indices.is_empty(), "{what} meshed empty");
    let ledger = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::BitsZeroFolded,
        Degenerate::SkipEdge,
    );
    assert!(
        ledger.strictly_paired(),
        "{what}: {} edges are open or non-manifold, or the shell is inconsistently wound",
        open_edges(&mesh.positions, &mesh.indices, Key::Bits)
    );
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    assert!(
        volume > 0.0,
        "{what}: wound inward (signed volume {volume})"
    );
    volume
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    (0..3).map(|k| a[k] * b[k]).sum()
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|k| a[k] - b[k])
}

/// Inch -> metre: `structural_analysis_curve.ifc`'s assigned length unit.
const INCH_TO_METRE: f64 = 0.0254;
/// The structural member rule's tube: a square section 0.1 m wide in world
/// metres (not 0.1 file units).
const TUBE_WIDTH: f64 = 0.1;

/// `structural_analysis_curve.ifc` has 3 `IfcStructuralCurveMember`s forming a
/// continuous beam, in FILE units:
///   - #228 "Curve Member #1": (0,0,0) -> (0,0,120)
///   - #263 "Curve Member #2": (192,0,0) -> (192,0,120)
///   - #296 "Curve Member #3": (0,0,120) -> (192,0,120)
///
/// The project's assigned length unit (`IFCUNITASSIGNMENT` on `#207`) is
/// `#31`, an `IfcConversionBasedUnit` named 'inch' with a 0.0254 factor to
/// metre — NOT the plain `IfcSIUnit` `#28` (METRE) that conversion is
/// expressed against, which is easy to over-read as the project's own unit
/// since it is the only `IFCSIUNIT(*,.LENGTHUNIT.,...)` line in the file.
/// `process_geometry` reports this (`ModelMetadata.length_unit_scale ==
/// Some(0.0254)`) and scales mesh output to metres.
///
/// Each tube is read without assuming its vertex order: its extent along the
/// member's axis is the member's two endpoints, every vertex sits within the
/// section's half-diagonal of that axis (the farthest at exactly it), and the
/// enclosed volume is the 0.1 m x 0.1 m section times the member's length.
#[test]
fn structural_curve_members_mesh_to_a_visible_tube() {
    let source =
        ifc_lite_testkit::fixture_text_or_skip!("ifcopenshell/structural_analysis_curve.ifc");
    let result = process_geometry(&source);
    assert_eq!(
        result.metadata.length_unit_scale,
        Some(INCH_TO_METRE),
        "the assigned unit is the 'inch' conversion-based unit #31, not the SI metre #28"
    );

    const TOL: f64 = 1e-3;
    for (name, start, end) in [
        ("Curve Member #1", [0., 0., 0.], [0., 0., 120.]),
        ("Curve Member #2", [192., 0., 0.], [192., 0., 120.]),
        ("Curve Member #3", [0., 0., 120.], [192., 0., 120.]),
    ] {
        let id = curve_member_id(&source, name);
        let what = format!("{name} (#{id})");
        let (start, end) = (
            start.map(|c| c * INCH_TO_METRE),
            end.map(|c| c * INCH_TO_METRE),
        );
        let mesh = member_mesh(&result, id);
        let volume = assert_closed_outward(mesh, &what);

        let axis = sub(end, start);
        let length = dot(axis, axis).sqrt();
        let dir = axis.map(|c| c / length);
        let vertices = world_vertices(mesh);
        assert!(
            vertices.iter().all(|v| v.iter().all(|c| c.is_finite())),
            "{what}: every world vertex must be finite"
        );
        let along: Vec<f64> = vertices.iter().map(|v| dot(sub(*v, start), dir)).collect();
        let (lo, hi) = along
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &t| {
                (lo.min(t), hi.max(t))
            });
        assert!(
            lo.abs() < TOL && (hi - length).abs() < TOL,
            "{what}: spans {lo}..{hi} along its axis, want 0..{length}"
        );
        let radial = vertices
            .iter()
            .zip(&along)
            .map(|(v, t)| {
                let off = sub(sub(*v, start), dir.map(|c| c * t));
                dot(off, off).sqrt()
            })
            .fold(0.0, f64::max);
        let half_diagonal = TUBE_WIDTH / 2.0 * std::f64::consts::SQRT_2;
        assert!(
            (radial - half_diagonal).abs() < 1e-4,
            "{what}: farthest vertex is {radial} m off the member axis, want the section's half-diagonal {half_diagonal}"
        );
        let want = TUBE_WIDTH * TUBE_WIDTH * length;
        assert!(
            (volume - want).abs() / want < 1e-3,
            "{what}: encloses {volume} m³, want {want}"
        );
    }
}

/// The tube's centreline, one point per path point, in path order.
///
/// The structural member rule emits four sides of `side` vertices each (one
/// vertex pair per path point, in path order), then the eight cap vertices.
/// Each pair's midpoint is that side face's centre at the path point, offset
/// half the tube width off the edge (side 0's is +Z for these edges in the xy
/// plane); the mean of the four sides' midpoints is the section centre, so
/// the path is recovered whatever way the square section is turned.
fn centreline(mesh: &MeshData) -> Vec<[f64; 3]> {
    let side = (mesh.positions.len() / 3 - 8) / 4;
    (0..side / 2)
        .map(|i| {
            let mut sum = [0.0; 3];
            for k in 0..4 {
                let (a, b) = (
                    world_position(mesh, k * side + 2 * i),
                    world_position(mesh, k * side + 2 * i + 1),
                );
                (0..3).for_each(|axis| sum[axis] += (a[axis] + b[axis]) / 8.0);
            }
            sum
        })
        .collect()
}

fn assert_near(got: [f64; 3], want: [f64; 3], what: &str) {
    assert!(
        (0..3).all(|k| (got[k] - want[k]).abs() < 1e-6),
        "{what}: got {got:?}, want {want:?}"
    );
}

/// The polyline is authored (0,0,0) -> (5,5,0) -> (10,0,0) and used through a
/// reversed `IfcOrientedEdge`, so its path runs (10,0,0) -> (5,5,0) ->
/// (0,0,0). The circle is R = 10 about the origin in the xy plane, from
/// (10,0,0) to (-10,0,0) with `SameSense = .F.`: the negative-y semicircle.
#[test]
fn ifcopenshell_exported_edge_curve_honors_curve_sense_and_orientation() {
    let source =
        ifc_lite_testkit::fixture_text_or_skip!("ifcopenshell/generated_structural_edge_curve.ifc");
    let polyline_id = curve_member_id(&source, "Generated reversed polyline");
    let circle_id = curve_member_id(&source, "Generated reverse-sense circle");
    let result = process_geometry(&source);

    let polyline = member_mesh(&result, polyline_id);
    assert_closed_outward(polyline, "reversed polyline");
    let path = centreline(polyline);
    assert_eq!(
        path.len(),
        3,
        "two spans share one section at the bend: {path:?}"
    );
    assert_near(
        path[0],
        [10.0, 0.0, 0.0],
        "the reversed polyline starts at its authored end",
    );
    assert_near(
        path[1],
        [5.0, 5.0, 0.0],
        "the exporter-authored bend survives",
    );
    assert_near(
        path[2],
        [0.0, 0.0, 0.0],
        "the reversed polyline ends at its authored start",
    );

    let circle = member_mesh(&result, circle_id);
    assert_closed_outward(circle, "reverse-sense circle");
    let centres = centreline(circle);
    assert!(
        centres.len() > 2,
        "a circle arc must be sampled, got {centres:?}"
    );
    for c in &centres {
        let radius = (c[0] * c[0] + c[1] * c[1]).sqrt();
        assert!(
            (radius - 10.0).abs() < 1e-4,
            "arc point {c:?} is off the R = 10 circle ({radius})"
        );
        assert!(c[2].abs() < 1e-6, "arc point {c:?} left the z = 0 plane");
        assert!(
            c[1] < 1e-6,
            "SameSense=.F. must select the negative-y semicircle: {c:?}"
        );
    }
    assert!(
        centres.iter().any(|c| c[1] < -9.0),
        "the arc must reach the far side of the negative-y semicircle: {centres:?}"
    );
    assert_near(centres[0], [10.0, 0.0, 0.0], "the arc starts at EdgeStart");
    assert_near(
        centres[centres.len() - 1],
        [-10.0, 0.0, 0.0],
        "the arc ends at EdgeEnd",
    );
}

#[test]
fn structural_surface_member_meshes_face_hole_in_world_metres() {
    let source = ifc_lite_testkit::fixture_text_or_skip!(
        "ifcopenshell/generated_structural_surface_member.ifc"
    );
    let members = ids_of(&source, "IFCSTRUCTURALSURFACEMEMBER", "");
    assert_eq!(
        members.len(),
        1,
        "the fixture holds one IfcStructuralSurfaceMember"
    );
    let result = process_geometry(&source);
    assert_eq!(result.metadata.length_unit_scale, Some(0.001));

    let mesh = member_mesh(&result, members[0]);
    let volume = assert_closed_outward(mesh, "surface member");

    let vertices = world_vertices(mesh);
    let bounds = |axis: usize| {
        vertices
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(min, max), point| {
                (min.min(point[axis]), max.max(point[axis]))
            })
    };
    let tolerance = 1e-5;
    for (got, expected) in
        [bounds(0), bounds(1), bounds(2)]
            .into_iter()
            .zip([(1.0, 5.0), (2.0, 5.0), (2.9, 3.1)])
    {
        assert!(
            (got.0 - expected.0).abs() < tolerance,
            "min: {got:?} vs {expected:?}"
        );
        assert!(
            (got.1 - expected.1).abs() < tolerance,
            "max: {got:?} vs {expected:?}"
        );
    }

    // The member's Thickness (200 mm) makes the face a slab centred on it.
    assert!(
        (volume - 11.0 * 0.2).abs() < 1e-4,
        "4m x 3m face minus its 1m x 1m opening, 0.2 m thick, must enclose 2.2 m³, got {volume}"
    );
}
