// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression: an `IfcOpeningElement` whose REAL solid fully CONTAINS its host
//! must remove the host entirely (the boolean result is empty).
//!
//! A thin wall panel whose single opening spans the whole panel: the exact
//! subtract no-ops on the coincident shared faces and returns the host
//! re-triangulated at UNCHANGED volume — a spurious solid where the opening
//! should be. The fix detects true solid containment and drops the host.
//!
//! The control wall pins the discriminator: a normal window-sized opening (its
//! AABB sits INSIDE the wall) must still cut a hole and leave the wall standing
//! — the containment guard must not fire for ordinary voids.

use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::{propagate_voids_to_parts, GeometryRouter, Mesh};
use rustc_hash::FxHashMap;

const ENGULFED_WALL: u32 = 50;
const NORMAL_WALL: u32 = 150;

const IFC: &str = r##"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('engulfing-solid void regression'),'2;1');
FILE_NAME('engulf.ifc','2026-06-22T00:00:00',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#2=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCDIRECTION((0.,0.,1.));
#7=IFCDIRECTION((1.,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#5,#6,#7);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#8,$);
#1=IFCPROJECT('0proj0000000000000001',#2,'P',$,$,$,$,(#20),#10);
#30=IFCLOCALPLACEMENT($,#8);
#40=IFCCARTESIANPOINT((0.,0.));
#41=IFCDIRECTION((1.,0.));
#42=IFCAXIS2PLACEMENT2D(#40,#41);
/* --- engulfed wall #50: thin 2.0 x 0.1 panel, 3.0 high --- */
#43=IFCRECTANGLEPROFILEDEF(.AREA.,'',#42,2.,0.1);
#44=IFCEXTRUDEDAREASOLID(#43,#8,#6,3.);
#45=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#44));
#46=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));
#50=IFCWALLSTANDARDCASE('engulfedwall00000001',#2,'panel',$,$,#30,#46,'t1');
/* opening #65: 2.4 x 0.3, 3.4 high -> contains the whole panel */
#61=IFCRECTANGLEPROFILEDEF(.AREA.,'',#42,2.4,0.3);
#62=IFCEXTRUDEDAREASOLID(#61,#8,#6,3.4);
#63=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#62));
#64=IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#65=IFCOPENINGELEMENT('engulfopening000001',#2,'op',$,$,#30,#64,'t2');
#70=IFCRELVOIDSELEMENT('engulfvoid00000001',#2,$,$,#50,#65);
/* --- control wall #150: same panel, normal window-sized opening --- */
#143=IFCRECTANGLEPROFILEDEF(.AREA.,'',#42,2.,0.1);
#144=IFCEXTRUDEDAREASOLID(#143,#8,#6,3.);
#145=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#144));
#146=IFCPRODUCTDEFINITIONSHAPE($,$,(#145));
#150=IFCWALLSTANDARDCASE('normalwall00000001',#2,'wall',$,$,#30,#146,'t3');
/* window opening 0.5 x 0.3 from z=1 to z=2 -> AABB INSIDE the wall */
#180=IFCAXIS2PLACEMENT3D(#181,#6,#7);
#181=IFCCARTESIANPOINT((0.,0.,1.));
#161=IFCRECTANGLEPROFILEDEF(.AREA.,'',#42,0.5,0.3);
#162=IFCEXTRUDEDAREASOLID(#161,#180,#6,1.);
#163=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#162));
#164=IFCPRODUCTDEFINITIONSHAPE($,$,(#163));
#165=IFCOPENINGELEMENT('normalopening00001',#2,'op',$,$,#30,#164,'t4');
#170=IFCRELVOIDSELEMENT('normalvoid0000001',#2,$,$,#150,#165);
ENDSEC;
END-ISO-10303-21;"##;

fn mesh_volume(m: &Mesh) -> f64 {
    let v = |i: u32| {
        let b = i as usize * 3;
        [
            m.positions[b] as f64,
            m.positions[b + 1] as f64,
            m.positions[b + 2] as f64,
        ]
    };
    (m.indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (v(t[0]), v(t[1]), v(t[2]));
            a[0] * (b[1] * c[2] - b[2] * c[1])
                + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum::<f64>()
        / 6.0)
        .abs()
}

fn build_void_index(content: &str) -> FxHashMap<u32, Vec<u32>> {
    let mut void_index: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut scanner = EntityScanner::new(content);
    let mut decoder = EntityDecoder::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if type_name == "IFCRELVOIDSELEMENT" {
            if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
                if let (Some(h), Some(o)) = (entity.get_ref(4), entity.get_ref(5)) {
                    void_index.entry(h).or_default().push(o);
                }
            }
        }
    }
    let _ = propagate_voids_to_parts(&mut void_index, content, &mut decoder);
    void_index
}

#[test]
fn engulfing_solid_opening_removes_host_but_window_keeps_wall() {
    let entity_index = build_entity_index(IFC);
    let mut decoder = EntityDecoder::with_index(IFC, entity_index);
    let router = GeometryRouter::with_units(IFC, &mut decoder);
    let void_index = build_void_index(IFC);

    // Both walls have exactly one opening.
    assert_eq!(void_index.get(&ENGULFED_WALL).map(Vec::len), Some(1));
    assert_eq!(void_index.get(&NORMAL_WALL).map(Vec::len), Some(1));

    // --- Engulfed wall: the opening solid contains the whole panel. ---
    let wall = decoder
        .decode_by_id(ENGULFED_WALL)
        .expect("decode engulfed wall");
    let uncut = router
        .process_element(&wall, &mut decoder)
        .expect("process wall");
    assert!(
        (mesh_volume(&uncut) - 0.6).abs() < 0.05,
        "uncut panel volume = {:.4}, expected ~0.6 (2.0 x 0.1 x 3.0)",
        mesh_volume(&uncut)
    );
    let voided = router
        .process_element_with_voids(&wall, &mut decoder, &void_index)
        .expect("process engulfed wall with voids");
    assert!(
        voided.is_empty(),
        "engulfing-solid void must remove the host entirely; \
         got {} tris / {:.4} volume",
        voided.triangle_count(),
        mesh_volume(&voided)
    );
    // The host must be flagged CONSUMED so the element pipeline keeps the empty
    // result instead of falling back to the un-cut host (the bug that made the
    // panel re-appear after the first fix).
    assert!(
        router.host_consumed_by_void(ENGULFED_WALL),
        "engulfed host must be flagged consumed so the un-cut fallback is suppressed"
    );

    // --- Control wall: a window-sized opening must NOT empty the wall. ---
    let nwall = decoder
        .decode_by_id(NORMAL_WALL)
        .expect("decode normal wall");
    let nvoided = router
        .process_element_with_voids(&nwall, &mut decoder, &void_index)
        .expect("process normal wall with voids");
    assert!(
        !nvoided.is_empty() && mesh_volume(&nvoided) > 0.4,
        "a normal window opening must leave the wall standing; got {} tris / {:.4} volume \
         — the containment guard fired on an ordinary void",
        nvoided.triangle_count(),
        mesh_volume(&nvoided)
    );
    assert!(
        !router.host_consumed_by_void(NORMAL_WALL),
        "an ordinary windowed wall must NOT be flagged consumed"
    );
}

// #14414: a translated 25 mm panel with an opening flush to its outer face.
const TRANSLATED: &str = r##"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('cover.ifc','2026-12-21T00:00:00',('Test'),('Test'),'Test','Test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#11=IFCCARTESIANPOINT((0.,0.,0.));
#12=IFCDIRECTION((0.,0.,1.));
#13=IFCDIRECTION((1.,0.,0.));
#14=IFCAXIS2PLACEMENT3D(#11,#12,#13);
#15=IFCDIRECTION((0.,1.));
#16=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#14,#15);
#23=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#39=IFCUNITASSIGNMENT((#23));
#40=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#16),#39);
#41=IFCCARTESIANPOINT((0.,0.,0.));
#42=IFCDIRECTION((0.,0.,1.));
#43=IFCDIRECTION((1.,0.,0.));
#44=IFCAXIS2PLACEMENT3D(#41,#42,#43);
#45=IFCLOCALPLACEMENT($,#44);
#46=IFCCARTESIANPOINT((0.,0.,0.));
#47=IFCDIRECTION((0.,0.,1.));
#48=IFCDIRECTION((1.,0.,0.));
#49=IFCAXIS2PLACEMENT3D(#46,#47,#48);
#50=IFCLOCALPLACEMENT(#45,#49);
#51=IFCCARTESIANPOINT((0.,0.,52500.));
#52=IFCDIRECTION((0.,0.,1.));
#53=IFCDIRECTION((1.,0.,0.));
#54=IFCAXIS2PLACEMENT3D(#51,#52,#53);
#55=IFCLOCALPLACEMENT(#50,#54);
#56=IFCCARTESIANPOINT((11119.9998883,43952.5231733,0.));
#57=IFCDIRECTION((0.,0.,1.));
#58=IFCDIRECTION((1.,0.,0.));
#59=IFCAXIS2PLACEMENT3D(#56,#57,#58);
#60=IFCLOCALPLACEMENT(#55,#59);
#61=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#16,$,.MODEL_VIEW.,$);
#62=IFCCARTESIANPOINT((0.,0.));
#63=IFCCARTESIANPOINT((5069.99990493,0.));
#64=IFCCARTESIANPOINT((5069.99990493,25.));
#65=IFCCARTESIANPOINT((0.,25.));
#66=IFCPOLYLINE((#62,#63,#64,#65,#62));
#67=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#66);
#68=IFCCARTESIANPOINT((0.,0.,0.));
#69=IFCDIRECTION((0.,0.,1.));
#70=IFCDIRECTION((1.,0.,0.));
#71=IFCAXIS2PLACEMENT3D(#68,#69,#70);
#72=IFCDIRECTION((0.,0.,1.));
#73=IFCEXTRUDEDAREASOLID(#67,#71,#72,2390.);
#74=IFCSHAPEREPRESENTATION(#61,'Body','SweptSolid',(#73));
#84=IFCPRODUCTDEFINITIONSHAPE($,$,(#74));
#85=IFCWALLSTANDARDCASE('0000000000000000000002',$,'Wall',$,$,#60,#84,$,.NOTDEFINED.);
#86=IFCCARTESIANPOINT((2534.99990493,0.,0.));
#87=IFCDIRECTION((0.,0.,1.));
#88=IFCDIRECTION((1.,0.,0.));
#89=IFCAXIS2PLACEMENT3D(#86,#87,#88);
#90=IFCLOCALPLACEMENT(#60,#89);
#91=IFCCARTESIANPOINT((0.,0.));
#92=IFCDIRECTION((1.,0.));
#93=IFCAXIS2PLACEMENT2D(#91,#92);
#94=IFCRECTANGLEPROFILEDEF(.AREA.,'',#93,5070.,2390.);
#95=IFCCARTESIANPOINT((0.,25.,1195.));
#96=IFCDIRECTION((0.,-1.,0.));
#97=IFCDIRECTION((-1.,0.,0.));
#98=IFCAXIS2PLACEMENT3D(#95,#96,#97);
#99=IFCDIRECTION((0.,0.,1.));
#100=IFCEXTRUDEDAREASOLID(#94,#98,#99,75.);
#101=IFCSHAPEREPRESENTATION(#61,'Body','SweptSolid',(#100));
#105=IFCPRODUCTDEFINITIONSHAPE($,$,(#101));
#106=IFCOPENINGELEMENT('0000000000000000000003',$,'Opening',$,$,#90,#105,$,.OPENING.);
#107=IFCRELVOIDSELEMENT('0000000000000000000004',$,$,$,#85,#106);
ENDSEC;
END-ISO-10303-21;
"##;

fn translated_cut(content: &str, local: bool) -> (Mesh, bool) {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let router = GeometryRouter::with_scale_and_local_frame(0.001, local);
    let wall = decoder.decode_by_id(85).unwrap();
    let out = router
        .process_element_with_voids(&wall, &mut decoder, &build_void_index(content))
        .unwrap();
    (out, router.host_consumed_by_void(85))
}

#[test]
fn translated_full_cover_consumes_panel() {
    let at_origin = TRANSLATED.replace("11119.9998883,43952.5231733", "0.,0.");
    for content in [TRANSLATED, at_origin.as_str()] {
        for local in [true, false] {
            let (mesh, consumed) = translated_cut(content, local);
            assert!(
                mesh.is_empty() && consumed,
                "local={local}: {} triangles, consumed={consumed}",
                mesh.triangle_count()
            );
        }
    }
}

/// #14594: where the outer face lies halfway between two planes of the kernel grid,
/// snapping moves it half a cell off the opening's face. The first two places do that in
/// both frames, the others at most in world coordinates.
#[test]
fn a_full_cover_consumes_the_panel_wherever_it_stands() {
    let halfway = ["475.00762939453125", "7975.00762939453125"];
    let others = ["33000.", "43950.", "43952.5", "44000.", "50000.", "60000.", "70000.", "100000.", "900000."];
    for y in halfway.into_iter().chain(others) {
        let moved = TRANSLATED.replace("11119.9998883,43952.5231733", &format!("0.,{y}"));
        for local in [true, false] {
            let (mesh, consumed) = translated_cut(&moved, local);
            assert!(
                mesh.is_empty() && consumed,
                "{y} mm, local={local}: {} triangles, consumed={consumed}",
                mesh.triangle_count()
            );
        }
    }
}

#[test]
fn narrower_opening_preserves_both_millimetre_strips() {
    let narrow = TRANSLATED.replace("#93,5070.", "#93,5068.");
    for local in [true, false] {
        let (mesh, consumed) = translated_cut(&narrow, local);
        assert!(!consumed);
        let (min, max) = mesh.bounds();
        assert!((max.x - min.x - 5.07).abs() < 0.0001);
        let expected = 0.002 * 0.025 * 2.39;
        let volume = mesh_volume(&mesh);
        assert!((volume - expected).abs() < expected * 0.02, "local={local}: volume {volume}");
    }
}

/// The engulfed wall with an opening of this outline and height instead of its box.
fn with_outline(ring: &[[f64; 2]], height: &str) -> String {
    let points: String =
        ring.iter().enumerate().map(|(i, [x, y])| format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n", 200 + i)).collect();
    let refs: String = (0..ring.len()).map(|i| format!("#{},", 200 + i)).collect();
    let outline = format!("{points}#250=IFCPOLYLINE(({refs}#200));\n#61=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'',#250);");
    let (old_outline, old_solid) =
        ("#61=IFCRECTANGLEPROFILEDEF(.AREA.,'',#42,2.4,0.3);", "#62=IFCEXTRUDEDAREASOLID(#61,#8,#6,3.4);");
    assert!(IFC.contains(old_outline) && IFC.contains(old_solid));
    IFC.replace(old_outline, &outline).replace(old_solid, &format!("#62=IFCEXTRUDEDAREASOLID(#61,#8,#6,{height});"))
}

fn engulfed_cut(content: &str, local: bool) -> (Mesh, bool) {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let router = GeometryRouter::with_scale_and_local_frame(1.0, local);
    let wall = decoder.decode_by_id(ENGULFED_WALL).unwrap();
    let out = router.process_element_with_voids(&wall, &mut decoder, &build_void_index(content)).unwrap();
    (out, router.host_consumed_by_void(ENGULFED_WALL))
}

/// #15296: the opening reaches past the wall, or ends on its faces, and has a notch 0.4 m
/// wide. What the notch keeps out of the opening stays: 10 mm, half or all of the thickness.
#[test]
fn a_notch_in_an_engulfing_opening_keeps_its_piece_of_the_wall() {
    // Half the length and thickness of the opening, its height, and how deep the notches go.
    let past_the_wall = (1.2, 0.15, "3.4", vec![-0.04, 0.0, 0.1]);
    let on_its_faces = (1.0, 0.05, "3.", vec![-0.04, 0.0]);
    for (x, y, height, notches) in [past_the_wall, on_its_faces] {
        for notch in notches {
            let ring = [[-x, -y], [0.3, -y], [0.3, notch], [0.7, notch], [0.7, -y], [x, -y], [x, y], [-x, y]];
            let content = with_outline(&ring, height);
            let thickness = notch.min(0.05) + 0.05;
            for local in [true, false] {
                let name = format!("opening to {y}, notch to {notch}, local={local}");
                let (mesh, consumed) = engulfed_cut(&content, local);
                assert!(!consumed && !mesh.is_empty(), "{name}: the whole wall is gone");
                let (volume, expected) = (mesh_volume(&mesh), 0.4 * thickness * 3.0);
                assert!((volume - expected).abs() < expected * 0.01, "{name}: {volume} m3, expected {expected}");
                let (min, max) = mesh.bounds();
                for (size, expected) in [(max.x - min.x, 0.4), (max.y - min.y, thickness), (max.z - min.z, 3.0)] {
                    assert!((f64::from(size) - expected).abs() < 1e-4, "{name}: {size} m, expected {expected}");
                }
            }
        }
    }
}

/// A notch that ends before the wall leaves nothing of it.
#[test]
fn a_notch_beside_the_wall_still_removes_it() {
    let ring = [[-1.2, -0.15], [0.3, -0.15], [0.3, -0.1], [0.7, -0.1], [0.7, -0.15], [1.2, -0.15], [1.2, 0.15], [-1.2, 0.15]];
    let content = with_outline(&ring, "3.4");
    for local in [true, false] {
        let (mesh, consumed) = engulfed_cut(&content, local);
        assert!(mesh.is_empty() && consumed, "local={local}: {} triangles", mesh.triangle_count());
    }
}
