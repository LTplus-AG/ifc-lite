// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! An opening whose body is raw coordinates (a Brep, a face set, a surface
//! model) and lies more than 1 km out in its own frame is rebased by the model
//! RTC in f64 before narrowing and marked `rtc_applied` (#5698). The opening's
//! bounds probe then took the RTC off a second time, so with the per-mesh
//! local frame off (the native default) the cutter box landed one RTC away
//! from the host and the whole cut went missing.
//!
//! The host is a 2 x 1 x 1 m raw Brep at `X` along its element's X axis; the
//! cutter overlaps it from `X + 1.25`, so the cut host ends at `X + 1.25`.
//! Both sit under a site placed at `SITE`, optionally turned 90 degrees.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;

const SITE: f64 = 100.0;
const CUT_AT: f64 = 1.25;

#[derive(Clone, Copy, Debug)]
enum Cutter {
    Brep,
    Triangulated,
    Polygonal,
    FaceBased,
    ShellBased,
    MappedBrep,
}

const CUTTERS: [Cutter; 6] = [
    Cutter::Brep,
    Cutter::Triangulated,
    Cutter::Polygonal,
    Cutter::FaceBased,
    Cutter::ShellBased,
    Cutter::MappedBrep,
];

/// Outward quads over corners numbered x = bit 0, y = bit 1, z = bit 2.
const QUADS: [[usize; 4]; 6] = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];

fn corners(min: [f64; 3], max: [f64; 3]) -> Vec<[f64; 3]> {
    (0..8)
        .map(|c| [0, 1, 2].map(|axis| if c >> axis & 1 == 0 { min[axis] } else { max[axis] }))
        .collect()
}

fn point(p: [f64; 3]) -> String {
    format!("({:.4},{:.4},{:.4})", p[0], p[1], p[2])
}

fn refs(ids: impl Iterator<Item = usize>) -> String {
    ids.map(|id| format!("#{id}")).collect::<Vec<_>>().join(",")
}

/// A closed box item of `kind` from ids `base..`; returns its STEP and id.
fn raw_box(base: usize, min: [f64; 3], max: [f64; 3], kind: Cutter) -> (String, usize) {
    let corners = corners(min, max);
    let mut s = String::new();
    let item = base + 90;
    match kind {
        Cutter::Triangulated | Cutter::Polygonal => {
            let list = corners.iter().copied().map(point).collect::<Vec<_>>().join(",");
            s.push_str(&format!("#{}=IFCCARTESIANPOINTLIST3D(({list}),$);", base));
            if let Cutter::Triangulated = kind {
                let tris = QUADS
                    .iter()
                    .flat_map(|q| [[q[0], q[1], q[2]], [q[0], q[2], q[3]]])
                    .map(|t| format!("({},{},{})", t[0] + 1, t[1] + 1, t[2] + 1))
                    .collect::<Vec<_>>()
                    .join(",");
                s.push_str(&format!("#{item}=IFCTRIANGULATEDFACESET(#{base},$,.T.,({tris}),$);"));
            } else {
                for (i, q) in QUADS.iter().enumerate() {
                    s.push_str(&format!(
                        "#{}=IFCINDEXEDPOLYGONALFACE(({},{},{},{}));",
                        base + 10 + i,
                        q[0] + 1,
                        q[1] + 1,
                        q[2] + 1,
                        q[3] + 1
                    ));
                }
                s.push_str(&format!("#{item}=IFCPOLYGONALFACESET(#{base},.T.,({}),$);", refs(base + 10..base + 16)));
            }
        }
        _ => {
            for (i, &p) in corners.iter().enumerate() {
                s.push_str(&format!("#{}=IFCCARTESIANPOINT({});", base + i, point(p)));
            }
            for (i, q) in QUADS.iter().enumerate() {
                let (lp, bound, face) = (base + 20 + i, base + 30 + i, base + 40 + i);
                s.push_str(&format!(
                    "#{lp}=IFCPOLYLOOP(({}));#{bound}=IFCFACEOUTERBOUND(#{lp},.T.);#{face}=IFCFACE((#{bound}));",
                    refs(q.iter().map(|v| base + v))
                ));
            }
            let faces = refs(base + 40..base + 46);
            s.push_str(&format!("#{}=IFCCLOSEDSHELL(({faces}));", base + 50));
            s.push_str(&match kind {
                Cutter::FaceBased => format!(
                    "#{}=IFCCONNECTEDFACESET(({faces}));#{item}=IFCFACEBASEDSURFACEMODEL((#{}));",
                    base + 51,
                    base + 51
                ),
                Cutter::ShellBased => format!("#{item}=IFCSHELLBASEDSURFACEMODEL((#{}));", base + 50),
                _ => format!("#{item}=IFCFACETEDBREP(#{});", base + 50),
            });
        }
    }
    (s, item)
}

/// Host #60 voided by opening #80, both under site placement #9.
fn fixture(x: f64, cutter: Cutter, rotated: bool) -> String {
    let (host, host_item) = raw_box(100, [x, 0.0, 0.0], [x + 2.0, 1.0, 1.0], Cutter::Brep);
    let shape = if let Cutter::MappedBrep = cutter { Cutter::Brep } else { cutter };
    let (body, item) = raw_box(300, [x + CUT_AT, -0.5, -0.5], [x + CUT_AT + 2.0, 1.5, 1.5], shape);
    let opening_item = if let Cutter::MappedBrep = cutter {
        format!(
            "#71=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#{item}));#72=IFCREPRESENTATIONMAP(#2,#71);\
             #73=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);#74=IFCMAPPEDITEM(#72,#73);"
        )
    } else {
        String::new()
    };
    let opening_ref = if opening_item.is_empty() { item } else { 74 };
    let reference = if rotated { "(0.,1.,0.)" } else { "(1.,0.,0.)" };
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#4=IFCDIRECTION((0.,0.,1.));\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);\
         #6=IFCCARTESIANPOINT(({SITE},{SITE},0.));#7=IFCDIRECTION({reference});\
         #8=IFCAXIS2PLACEMENT3D(#6,#4,#7);#9=IFCLOCALPLACEMENT($,#8);#10=IFCLOCALPLACEMENT(#9,#2);\
         {host}#50=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#{host_item}));#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\
         #60=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,'Host',$,$,#10,#51,$,$);\
         {body}{opening_item}#70=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#{opening_ref}));\
         #75=IFCPRODUCTDEFINITIONSHAPE($,$,(#70));\
         #80=IFCOPENINGELEMENT('0000000000000000000001',$,'Opening',$,$,#10,#75,$,.OPENING.);\
         #81=IFCRELVOIDSELEMENT('0000000000000000000002',$,$,$,#60,#80);"
    )
}

/// The cut host's extent along its element X axis, from `origin + position + rtc`.
fn element_x_extent(mesh: &Mesh, rtc: [f64; 3], rotated: bool) -> (f64, f64) {
    mesh.positions
        .chunks_exact(3)
        .map(|p| {
            let world = [0, 1].map(|k| p[k] as f64 + mesh.origin[k] + rtc[k] - SITE);
            if rotated { world[1] } else { world[0] }
        })
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| (lo.min(x), hi.max(x)))
}

#[test]
fn raw_opening_cutters_cut_under_an_rtc_offset_in_both_frames() {
    let mut failures = Vec::new();
    for x in [10.0, 2_000.0, 10_000.0] {
        for rotated in [false, true] {
            // The site itself, and an RTC at the geometry as the loader picks it.
            let far = if rotated { [SITE, SITE + x, 0.0] } else { [SITE + x, SITE, 0.0] };
            for rtc in [[SITE, SITE, 0.0], far] {
                for local_frame in [false, true] {
                    for cutter in CUTTERS {
                        let mut router = GeometryRouter::with_scale_and_local_frame(1.0, local_frame);
                        router.set_rtc_offset((rtc[0], rtc[1], rtc[2]));
                        let source = fixture(x, cutter, rotated);
                        let mut decoder = EntityDecoder::new(&source);
                        let element = decoder.decode_by_id(60).unwrap();
                        let index = FxHashMap::from_iter([(60, vec![80])]);
                        let mesh = router.process_element_with_voids(&element, &mut decoder, &index).unwrap();
                        let (lo, hi) = element_x_extent(&mesh, rtc, rotated);
                        // f32 at 10 km holds 1 mm; the uncut host ends 0.75 m further.
                        if (lo - x).abs() > 2.0e-3 || (hi - (x + CUT_AT)).abs() > 2.0e-3 {
                            failures.push(format!(
                                "x {x}, rotated {rotated}, rtc {rtc:?}, local frame {local_frame}, {cutter:?}: \
                                 host spans {:.4} .. {:.4} from x, want 0 .. {CUT_AT}",
                                lo - x,
                                hi - x
                            ));
                        }
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} cut(s) wrong:\n{}", failures.len(), failures.join("\n"));
}

/// Site turned 90 degrees, building turned 90 degrees and moved inside it,
/// host at the building's frame, and the opening placed 0.5 m along the host's
/// X axis with its raw body shifted back by the same amount.
const SITE_TURN: f64 = 90.0;
const BUILDING_AT: [f64; 2] = [3.0, 4.0];
const OPENING_AT: f64 = 0.5;

fn nested_fixture(x: f64, cutter: Cutter) -> String {
    let (host, host_item) = raw_box(100, [x, 0.0, 0.0], [x + 2.0, 1.0, 1.0], Cutter::Brep);
    let shape = if let Cutter::MappedBrep = cutter { Cutter::Brep } else { cutter };
    let start = x + CUT_AT - OPENING_AT;
    let (body, item) = raw_box(300, [start, -0.5, -0.5], [start + 2.0, 1.5, 1.5], shape);
    let opening_item = if let Cutter::MappedBrep = cutter {
        format!(
            "#71=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#{item}));#72=IFCREPRESENTATIONMAP(#2,#71);\
             #73=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);#74=IFCMAPPEDITEM(#72,#73);"
        )
    } else {
        String::new()
    };
    let opening_ref = if opening_item.is_empty() { item } else { 74 };
    let (c, s) = (SITE_TURN.to_radians().cos(), SITE_TURN.to_radians().sin());
    let [bx, by] = BUILDING_AT;
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#4=IFCDIRECTION((0.,0.,1.));\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);\
         #6=IFCCARTESIANPOINT(({SITE},{SITE},0.));#7=IFCDIRECTION(({c:.15},{s:.15},0.));\
         #8=IFCAXIS2PLACEMENT3D(#6,#4,#7);#9=IFCLOCALPLACEMENT($,#8);\
         #11=IFCCARTESIANPOINT(({bx},{by},0.));#12=IFCDIRECTION((0.,1.,0.));\
         #13=IFCAXIS2PLACEMENT3D(#11,#4,#12);#14=IFCLOCALPLACEMENT(#9,#13);#10=IFCLOCALPLACEMENT(#14,#2);\
         #15=IFCCARTESIANPOINT(({OPENING_AT},0.,0.));#16=IFCAXIS2PLACEMENT3D(#15,$,$);\
         #17=IFCLOCALPLACEMENT(#10,#16);\
         {host}#50=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#{host_item}));#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\
         #60=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,'Host',$,$,#10,#51,$,$);\
         {body}{opening_item}#70=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#{opening_ref}));\
         #75=IFCPRODUCTDEFINITIONSHAPE($,$,(#70));\
         #80=IFCOPENINGELEMENT('0000000000000000000001',$,'Opening',$,$,#17,#75,$,.OPENING.);\
         #81=IFCRELVOIDSELEMENT('0000000000000000000002',$,$,$,#60,#80);"
    )
}

/// World XY of a point on the host's element X axis, through the nested chain.
fn nested_world(x: f64) -> [f64; 2] {
    let (c, s) = (SITE_TURN.to_radians().cos(), SITE_TURN.to_radians().sin());
    // Building turned 90 degrees: element X runs along the site's Y.
    let site = [BUILDING_AT[0], BUILDING_AT[1] + x];
    [SITE + c * site[0] - s * site[1], SITE + s * site[0] + c * site[1]]
}

/// The inverse of `nested_world`: element X of a world point.
fn nested_element_x(world: [f64; 2]) -> f64 {
    let (c, s) = (SITE_TURN.to_radians().cos(), SITE_TURN.to_radians().sin());
    let d = [world[0] - SITE, world[1] - SITE];
    let site_y = -s * d[0] + c * d[1];
    site_y - BUILDING_AT[1]
}

#[test]
fn raw_opening_cutters_cut_through_a_nested_turned_chain() {
    let mut failures = Vec::new();
    for x in [10.0, 2_000.0, 10_000.0] {
        let far = nested_world(x);
        for rtc in [[SITE, SITE, 0.0], [far[0], far[1], 0.0]] {
            for local_frame in [false, true] {
                for cutter in CUTTERS {
                    let mut router = GeometryRouter::with_scale_and_local_frame(1.0, local_frame);
                    router.set_rtc_offset((rtc[0], rtc[1], rtc[2]));
                    let source = nested_fixture(x, cutter);
                    let mut decoder = EntityDecoder::new(&source);
                    let element = decoder.decode_by_id(60).unwrap();
                    let index = FxHashMap::from_iter([(60, vec![80])]);
                    let mesh = router.process_element_with_voids(&element, &mut decoder, &index).unwrap();
                    let (lo, hi) = mesh
                        .positions
                        .chunks_exact(3)
                        .map(|p| nested_element_x([0, 1].map(|k| p[k] as f64 + mesh.origin[k] + rtc[k])))
                        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| (lo.min(v), hi.max(v)));
                    if (lo - x).abs() > 2.0e-3 || (hi - (x + CUT_AT)).abs() > 2.0e-3 {
                        failures.push(format!(
                            "x {x}, rtc {rtc:?}, local frame {local_frame}, {cutter:?}: \
                             host spans {:.4} .. {:.4} from x, want 0 .. {CUT_AT}",
                            lo - x,
                            hi - x
                        ));
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} cut(s) wrong:\n{}", failures.len(), failures.join("\n"));
}
