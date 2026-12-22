// SPDX-License-Identifier: MPL-2.0
//! #14048: attribution's working lists are refunded with the part, not kept with the product.
use super::*;
use crate::retained_requests::RetainedSources;
use ifc_lite_geometry::resource::{BudgetStart, ProductBudget};

const IDENTITY: [f64; 16] = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];
/// A 4 x 2 m wall #10, 3 m tall: its extruded solid #13 is the one admitted request.
const WALL: &str = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,(#2),#3);#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));#4=IFCCARTESIANPOINT((0.,0.,0.));#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);#7=IFCLOCALPLACEMENT($,#5);#15=IFCDIRECTION((0.,0.,1.));
#10=IFCWALL('w',$,'Wall',$,$,#7,#11,$,$);#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#12=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#13));#13=IFCEXTRUDEDAREASOLID(#14,#5,#15,3.);
#14=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#16);#16=IFCPOLYLINE((#20,#21,#22,#23,#20));
#20=IFCCARTESIANPOINT((0.,0.));#21=IFCCARTESIANPOINT((4.,0.));#22=IFCCARTESIANPOINT((4.,2.));#23=IFCCARTESIANPOINT((0.,2.));
ENDSEC;END-ISO-10303-21;";

fn host() -> Operand {
    let sources = RetainedSources::extrusions(WALL.as_bytes(), None);
    assert_eq!(sources.admitted.len(), 1, "{:?}", sources.refused);
    let request = sources.admitted[0].prepare(1).unwrap();
    let (faces, region) = face_surfaces::faces(request.recipe(), request.payload()).unwrap();
    Operand { item: request.recipe().solid_id(), via: 0, from_part: IDENTITY, sign: 1., stretch: 1., faces, region,
        rows_identify_faces: false, request: None, subtracted: false }
}

/// One kernel face: a fan of `count` triangles on the wall's top cap.
fn top_fan(count: u32) -> ShapePart {
    let mut positions = vec![2., 1., 3.];
    for i in 0..=count {
        let t = f64::from(i) / f64::from(count) * std::f64::consts::TAU;
        positions.extend([2. + 0.5 * t.cos(), 1. + 0.5 * t.sin(), 3.]);
    }
    let indices: Vec<u32> = (0..count).flat_map(|i| [0, i + 1, i + 2]).collect();
    ShapePart { layer: None, capped_volume_m3: None, normals: Some(vec![0.; indices.len() * 3]), positions, indices,
        revision_local_faces: vec![0; count as usize], world_from_object: IDENTITY, curved: false, halfspace_clipped: false,
        appearance: None, faces: None, instance_key: None, source_exact: false, surface: None }
}

#[test]
fn issue_14048_attribution_lists_are_refunded_with_the_part() {
    let count = 128;
    let mut part = top_fan(count);
    let operands = [host()];
    ProductBudget::new(BudgetStart::now(), 10_000_000, 1 << 30, 30_000).scope(|| {
        let resources = OwnedResourceContext::capture_current();
        let account = resource::current_account().expect("the product budget's account");
        let before = account.usage().live_bytes;
        let mut storage = Storage::default();
        assert_eq!(attribute(&mut part, &operands, 0.001, &mut storage, &resources).unwrap(), 0, "the cap plane applies");
        let faces = part.faces.as_ref().unwrap();
        assert_eq!(faces.table.iter().map(|k| k.role.as_str()).collect::<Vec<_>>(), ["cap(end)"]);
        // Role names are published output, retained on the account like every other.
        let roles: u64 = faces.table.iter().map(|k| k.role.len() as u64).sum();
        let kept = account.usage().live_bytes - before - roles;
        // The product keeps the table and one u32 key per triangle; the sort order alone
        // would be another 8 bytes per triangle.
        assert!(kept < u64::from(count) * 8, "{kept} bytes kept for {count} triangles");
        drop(storage);
        assert_eq!(account.usage().live_bytes - before, roles, "no working list stays charged");
    });
}

#[test]
fn issue_14048_an_uncut_planeless_sliver_row_still_gets_unit_normals() {
    use ifc_lite_geometry::document::{GeometryDocument, RetainedFaceSet};
    // Row 0 keeps two slivers whose facets cancel exactly: no Newell normal, so no plane,
    // and lowering's plane gate exempts slivers. Row 1 is a real triangle at z = 1.
    let positions = vec![0., 0., 0., 1., 0., 0., 2., 1e-13, 0., 0., 0., 1., 1., 0., 1., 0., 1., 1.];
    let triangles = vec![0, 1, 2, 0, 2, 1, 3, 4, 5];
    let mut document = GeometryDocument::new();
    let handle = document.add_retained_face_set(RetainedFaceSet { source_id: 7, positions: positions.clone(),
        triangles: triangles.clone(), rows: vec![0, 0, 1], row_count: 2, source_corners: Vec::new(),
        source_slots: Vec::new(), length_unit_scale: 1. }).unwrap();
    let (faces, region) = face_surfaces::faces(document.retained_recipe(handle).unwrap(),
        document.retained_payload(handle).unwrap()).unwrap();
    assert!(!matches!(faces[0].support, Support::Plane { .. }), "row 0 has no plane");
    let operands = [Operand { item: 7, via: 0, from_part: IDENTITY, sign: 1., stretch: 1., faces, region,
        rows_identify_faces: true, request: None, subtracted: false }];
    // The uncut set publishes its authored triangles; each kernel face index is its row.
    let mut part = ShapePart { layer: None, capped_volume_m3: None, normals: Some(vec![0.; triangles.len() * 3]),
        positions, indices: triangles, revision_local_faces: vec![0, 0, 1], world_from_object: IDENTITY,
        curved: false, halfspace_clipped: false, appearance: None, faces: None, instance_key: None,
        source_exact: true, surface: None };
    let resources = OwnedResourceContext::capture_current();
    let fallbacks = attribute(&mut part, &operands, 0.001, &mut Storage::default(), &resources).unwrap();
    assert_eq!(fallbacks, 1, "the planeless row is a counted fallback; row 1 takes its plane");
    // The normals stage keeps every non-zero corner and refuses a zero one as a contract
    // breach (`corner_normals`), so every corner must leave attribution unit length.
    for (corner, n) in part.normals.as_ref().unwrap().chunks_exact(3).enumerate() {
        let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        assert!((length - 1.).abs() < 1e-12, "corner {corner} left attribution as {n:?}");
    }
    assert_eq!(part.faces.as_ref().unwrap().table.iter().map(|k| k.role.as_str()).collect::<Vec<_>>(), ["row(0)", "row(1)"]);
}

#[test]
fn issue_14203_face_matches_are_admitted_before_growth_and_refunded_on_refusal() {
    use super::super::face_attribution::candidates;
    use resource::{Dimension, ExecutionAccount, ExecutionPolicy, ProgramStop, ResourceLimits};

    // One triangle on five coincident wall caps. Growth from 2 to 4 matches
    // needs both buffers briefly. Growth from 4 to 8 must stop at this limit.
    let operands = vec![host(); 5];
    let cap = [[1., 0.5, 3.], [3., 0.5, 3.], [2., 1.5, 3.]];
    let width = std::mem::size_of::<(Choice, bool)>() as u64;
    let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits {
        live_bytes: Some(6 * width), ..Default::default()
    }));
    let four = account.scope(|| candidates(&operands[..4], &cap, 0.001)).unwrap();
    assert_eq!(four.matches.len(), 4);
    assert_eq!(account.usage().peak_live_bytes, 6 * width);
    assert_eq!(account.usage().live_bytes, 4 * width);
    drop(four);
    assert_eq!(account.usage().live_bytes, 0);

    let failure = account.scope(|| candidates(&operands, &cap, 0.001)).unwrap_err();
    assert!(matches!(failure, Halt::Stopped(ProgramStop::ResourceRefused(r)) if r.dimension == Dimension::LiveBytes));
    assert_eq!(account.usage().peak_live_bytes, 6 * width);
    assert_eq!(account.usage().live_bytes, 0, "the rejected triangle keeps no match backing");
}
