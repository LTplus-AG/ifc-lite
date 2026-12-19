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
