// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14545: the place of a product whose coordinates stand in a point list.

use super::super::wire::{ChunkOutput, COL_PROD_IDS, COL_PROD_REP_MAP_IDS};
use super::super::UnboundedStreamScanner;

/// One placement at the origin for all, as in the reported file.
const SHARED: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);";
const LIST: &str = "((1240.091,-1735.817,74.),(1244.5,-1738.5,74.401),(1239.,-1700.,70.))";
const PLACED: [f32; 9] = [1240.091, -1735.817, 74.0, 1239.0, -1738.5, 70.0, 1244.5, -1700.0, 74.401];

fn list(id: u32, points: &str) -> String { format!("#{id}=IFCCARTESIANPOINTLIST3D({points});") }
fn faces(id: u32, list: u32) -> String { format!("#{id}=IFCTRIANGULATEDFACESET(#{list},$,$,((1,2,3)),$);") }
fn shape(id: u32, item: u32) -> String {
    format!("#{id}=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#{item}));#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{id}));", id + 1)
}
fn product(id: u32, shape: u32) -> String { format!("#{id}=IFCWALL($,$,$,$,$,#3,#{shape},$);") }
/// List `id`, its face set, its shape (two records) and the product `id + 4`.
fn object(id: u32, points: &str) -> [String; 4] {
    [list(id, points), faces(id + 1, id), shape(id + 2, id + 1), product(id + 4, id + 3)]
}

fn scan(chunks: &[&str]) -> Vec<ChunkOutput> {
    let mut scanner = UnboundedStreamScanner::new(true);
    let mut offset = 0;
    chunks.iter().map(|chunk| {
        let out = scanner.process_chunk_internal(chunk.as_bytes(), offset, false);
        offset += chunk.len() as u64;
        assert_eq!(out.prod_points.len(), 9 * out.col(COL_PROD_IDS).len());
        out
    }).collect()
}

/// The points of the one product of a file scanned in one push.
fn points(src: &str) -> Vec<f32> {
    let out = scan(&[src]).remove(0);
    assert_eq!(out.col(COL_PROD_IDS).len(), 1);
    assert_eq!(out.truncated_record_count, 0);
    out.prod_points
}

fn unknown(points: &[f32]) -> bool { !points.is_empty() && points.iter().all(|v| v.is_nan()) }

#[test]
fn one_placement_for_all_products_does_not_hide_where_they_are() {
    let src = format!("{SHARED}{}{}", object(10, LIST).concat(), object(20, "((-9.,8.,7.),(1.,2.,3.))").concat());
    let out = scan(&[&src]).remove(0);
    assert_eq!(out.col(COL_PROD_IDS), &[14, 24]);
    assert_eq!(out.prod_world_xyz, [0.0; 6], "the placement is reported as before");
    assert_eq!(out.prod_points[..9], PLACED);
    assert_eq!(out.prod_points[9..], [-9.0, 8.0, 7.0, -9.0, 2.0, 3.0, 1.0, 8.0, 7.0]);
}

#[test]
fn every_order_of_the_records_finds_the_list() {
    let [a, b, c, d] = object(10, LIST);
    for order in [[&a, &b, &c, &d], [&d, &c, &b, &a], [&b, &d, &a, &c]] {
        let src: String = order.into_iter().map(String::as_str).collect();
        assert_eq!(points(&format!("{src}{SHARED}")), PLACED);
    }
}

#[test]
fn records_of_an_earlier_push_are_found_and_later_ones_are_not() {
    let [a, b, c, d] = object(10, LIST);
    let out = scan(&[SHARED, &a, &b, &c, &d]);
    assert_eq!(out[4].prod_points, PLACED);
    // The list, or the face set too, comes in a later push.
    let out = scan(&[SHARED, &format!("{b}{c}{d}"), &a]);
    assert!(unknown(&out[1].prod_points));
    assert_eq!(out[1].prod_world_xyz, [0.0; 3]);
    let out = scan(&[SHARED, &format!("{c}{d}"), &format!("{a}{b}")]);
    assert!(unknown(&out[1].prod_points));
}

#[test]
fn a_file_cut_anywhere_reads_the_same_list() {
    let object = object(10, "(\n(1.24E3,/* a, (b; */-1735.817,74.), (+1244.5 ,-17385.e-1,74.401/**/),(1239,-1700.,.7e2)),$");
    let src = format!("{SHARED}{}", object.concat());
    let want: [f32; 9] = [1240.0, -1735.817, 74.0, 1239.0, -1738.5, 70.0, 1244.5, -1700.0, 74.401];
    for width in [1, 2, 3, 7, 11] {
        let parts: Vec<&str> = src.as_bytes().chunks(width).map(|c| std::str::from_utf8(c).unwrap()).collect();
        let found: Vec<f32> = scan(&parts).into_iter().flat_map(|out| out.prod_points).collect();
        assert_eq!(found, want, "in pushes of {width} bytes");
    }
    for cut in 0..=src.len() {
        let found: Vec<f32> = scan(&[&src[..cut], &src[cut..]]).into_iter().flat_map(|out| out.prod_points).collect();
        assert_eq!(found, want, "cut at {cut}");
    }
}

#[test]
fn points_and_box_follow_the_placement() {
    // The local x axis points along the world's y, local y along its -x.
    let turned = "#1=IFCCARTESIANPOINT((100.,200.,5.));#5=IFCDIRECTION((0.,0.,1.));#6=IFCDIRECTION((0.,1.,0.));\
                  #2=IFCAXIS2PLACEMENT3D(#1,#5,#6);#3=IFCLOCALPLACEMENT($,#2);";
    let found = points(&format!("{turned}{}", object(10, "((1.,2.,3.),(11.,-4.,0.))").concat()));
    assert_eq!(found, [98.0, 201.0, 8.0, 98.0, 201.0, 5.0, 104.0, 211.0, 8.0]);
}

#[test]
fn late_parent_transforms_the_original_points_once() {
    // #14545: the child's rotation cancels the late parent's rotation.
    let child = "#1=IFCCARTESIANPOINT((5.,0.,2.));#2=IFCAXIS2PLACEMENT3D(#1,#4,#5);#3=IFCLOCALPLACEMENT(#100,#2);\
                 #4=IFCDIRECTION((0.,0.,1.));#5=IFCDIRECTION((3.,4.,0.));";
    let parent = "#100=IFCLOCALPLACEMENT($,#101);#101=IFCAXIS2PLACEMENT3D(#102,#103,#104);\
                  #102=IFCCARTESIANPOINT((100.,20.,30.));#103=IFCDIRECTION((0.,0.,1.));#104=IFCDIRECTION((3.,-4.,0.));";
    let face = object(10, "((107.,18.,3.),(120.,12.,7.),(100.,10.,1.))").concat();
    let control = points(&format!("{child}{face}{parent}"));
    assert_eq!(control, [210., 34., 35., 203., 26., 33., 223., 34., 39.]);
    let out = scan(&[&format!("{child}{face}")]).remove(0);
    assert!(unknown(&out.prod_points));
    assert_eq!(out.pending_points.len(), 22);
    let mut request = out.pending_points;
    assert_eq!(request[0], 0.);
    request[0] = 100.;
    let mut replay = UnboundedStreamScanner::new(true);
    let missing = replay.resolve_late_products(&request);
    assert_eq!(missing.len(), 12);
    assert!(unknown(&missing));
    replay.process_chunk_internal(parent.as_bytes(), 0, false);
    let result = replay.resolve_late_products(&request);
    assert_eq!(&result[..3], &[103., 16., 32.]);
    assert_eq!(&result[3..], control.as_slice());
    request[13..].fill(f64::NAN);
    let origin_only = replay.resolve_late_products(&request);
    assert_eq!(&origin_only[..3], &result[..3]);
    assert!(unknown(&origin_only[3..]));
    assert!(replay.resolve_late_products(&request[..21]).is_empty());
}

#[test]
fn polygonal_and_irregular_face_sets_have_a_place_too() {
    for set in ["IFCPOLYGONALFACESET(#10,.T.,(#90),$)", "IFCTRIANGULATEDIRREGULARNETWORK(#10,$,.F.,((1,2,3)),$,(0))"] {
        let [a, _, c, d] = object(10, LIST);
        assert_eq!(points(&format!("{SHARED}{a}#11={set};{c}{d}")), PLACED, "{set}");
    }
    // Its triangles do not fit into what is kept of an ordinary record.
    let long = format!("IFCTRIANGULATEDIRREGULARNETWORK(#10,$,.F.,({}(1,2,3)),$,(0))", "(1,2,3),".repeat(4000));
    let [a, _, c, d] = object(10, LIST);
    assert_eq!(points(&format!("{SHARED}{a}#11={long};{c}{d}")), PLACED);
}

#[test]
fn every_face_set_of_the_selected_body_contributes_to_the_box_14545() {
    let near = "((2000.,1.,2.),(2010.,9.,1.),(2003.,3.,8.))";
    let far = "((5000.,-4.,0.),(5007.,6.,10.),(4997.,2.,-2.))";
    let sets = format!("{}{}{}{}", list(10, near), faces(11, 10), list(30, far), faces(31, 30));
    let child = "#1=IFCCARTESIANPOINT((3.,0.,2.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT(#100,#2);";
    let parent = "#100=IFCLOCALPLACEMENT($,#101);#101=IFCAXIS2PLACEMENT3D(#102,$,$);#102=IFCCARTESIANPOINT((100.,16.,30.));";
    for (items, first) in [("#11,#31", [2000., 1., 2.]), ("#31,#11", [5000., -4., 0.])] {
        let body = format!("{sets}#12=IFCSHAPEREPRESENTATION($,'Body','Tessellation',({items}));\
            #13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));{}", product(14, 13));
        let [x, y, z] = first;
        let direct = points(&format!("{child}{parent}{body}"));
        assert_eq!(direct, [103. + x, 16. + y, 32. + z, 2103., 12., 30., 5110., 25., 42.], "{items}");

        let out = scan(&[&format!("{child}{body}")]).remove(0);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
        assert!(unknown(&out.prod_points));
        let mut request = out.pending_points;
        assert_eq!(request.len(), 22, "one pending row per product");
        assert_eq!(request[0], 0.);
        request[0] = 100.;
        let mut replay = UnboundedStreamScanner::new(true);
        replay.process_chunk_internal(parent.as_bytes(), 0, false);
        let resolved = replay.resolve_late_products(&request);
        assert_eq!(&resolved[..3], &[103., 16., 32.]);
        assert_eq!(&resolved[3..], direct.as_slice(), "{items}");
    }
}

#[test]
fn face_bounds_stay_with_the_selected_body_and_require_all_its_lists_14545() {
    let base = format!("{SHARED}{}{}{}", list(10, LIST), faces(11, 10), faces(31, 30));
    let body = |items: &str| format!("#12=IFCSHAPEREPRESENTATION($,'Body',$,({items}));#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));{}", product(14, 13));
    // A missing later list or item must not produce a partial box.
    assert!(unknown(&points(&format!("{base}{}", body("#11,#31")))));
    assert!(unknown(&points(&format!("{base}{}", body("#11,#99")))));
    assert_eq!(points(&format!("{base}{}", body("#11,#1"))), PLACED);
    let other = list(30, "((5000.,1.,0.),(5001.,0.,0.),(5000.,0.,1.))");
    let filtered = format!("{base}{other}#32=IFCSHAPEREPRESENTATION($,'Body-FallBack','Tessellation',(#31));\
        #12=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#11));#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#32,#12));{}", product(14, 13));
    assert_eq!(points(&filtered), PLACED);
    // A point is not drawn. A solid is, but says nothing about its place here.
    assert_eq!(points(&format!("{base}{}", body("#1,#11"))), PLACED);
    let solid = "#40=IFCEXTRUDEDAREASOLID(#41,#2,#42,1.);";
    assert!(unknown(&points(&format!("{base}{solid}{}", body("#40,#11")))));
    // The points of a map are not in the frame of the product.
    let mapped = format!("{base}#50=IFCREPRESENTATIONMAP(#2,#12);#51=IFCMAPPEDITEM(#50,#52);\
        #60=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#51));#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));{}", product(14, 61));
    let out = scan(&[&mapped]).remove(0);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[50]);
    assert!(unknown(&out.prod_points));
}

#[test]
fn a_list_that_cannot_be_read_leaves_the_product_at_its_placement() {
    for bad in ["()", "$", "(())", "((1.,2.))", "((1.,2.,3.,4.))", "((1.,2.,3.),(4.,5.))", "((1.,x,3.))", "((1.,2.,3.),$)",
        "((1.,2.,1.E400))", "((1.,2.,3.)", "((1.,(2.),3.))", "((1.5.2,2.,3.))", "((1.5.2,3.))", "((1. 2. 3.))",
        "((1.,2.,3.)(4.,5.,6.))", "((1.,2.,3.),)", "((1.,2.,3.,))", "('1.',(1.,2.,3.))", "((1.,2.,3.))'x'", "1.,2.,3."] {
        assert!(unknown(&points(&format!("{SHARED}{}", object(10, bad).concat()))), "{bad}");
    }
    let long = format!("((1.,2.,3.{}))", "0".repeat(100));
    for cut in [0, SHARED.len() + 80] {
        let src = format!("{SHARED}{}", object(10, &long).concat());
        let found: Vec<f32> = scan(&[&src[..cut], &src[cut..]]).into_iter().flat_map(|out| out.prod_points).collect();
        // Only a number that has to be copied is limited.
        assert_eq!(unknown(&found), cut > 0, "cut at {cut}");
    }
    // No list, no face set, no placement.
    let [a, b, c, d] = object(10, LIST);
    assert!(unknown(&points(&format!("{SHARED}{b}{c}{d}"))));
    assert!(unknown(&points(&format!("{SHARED}{a}#11=IFCTRIANGULATEDFACESET($,$,$,((1,2,3)),$);{c}{d}"))));
    assert!(unknown(&points(&[a, b, c, d].concat())));
}

#[test]
fn tags_behind_the_points_do_not_count() {
    let tagged = "((1.,2.,3.),(4.,5.,6.)),('it''s (7.,8.,9.)','b;')";
    assert_eq!(points(&format!("{SHARED}{}", object(10, tagged).concat())), [1.0, 2.0, 3.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
}

#[test]
fn an_eight_point_box_is_read_in_full() {
    let corners = "((-10.,-20.,0.),(10.,-20.,0.),(10.,20.,0.),(-10.,20.,0.),\
                   (-10.,-20.,35.),(10.,-20.,35.),(10.,20.,35.),(-10.,20.,35.))";
    let src = format!("{SHARED}{}", object(10, corners).concat());
    let want = [-10.0, -20.0, 0.0, -10.0, -20.0, 0.0, 10.0, 20.0, 35.0];
    assert_eq!(points(&src), want);
    for width in [1, 7, 19] {
        let parts: Vec<&str> = src.as_bytes().chunks(width).map(|c| std::str::from_utf8(c).unwrap()).collect();
        let found: Vec<f32> = scan(&parts).into_iter().flat_map(|out| out.prod_points).collect();
        assert_eq!(found, want, "8-point box in pushes of {width} bytes");
    }
}

#[test]
fn ninth_vertex_sets_interior_extrema_even_when_split_across_pushes() {
    let body = "((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),\
                 (1.,0.,1.),(1.,1.,1.),(0.,1.,1.),(5000.,-42.,30.),(2.,2.,2.))";
    let src = format!("{SHARED}{}", object(10, body).concat());
    let want = [0.0, 0.0, 0.0, 0.0, -42.0, 0.0, 5000.0, 2.0, 30.0];
    assert_eq!(points(&src), want);
    let start = src.find("(5000.").unwrap();
    for cut in start..=start + "(5000.,-42.,30.),".len() {
        let found: Vec<f32> = scan(&[&src[..cut], &src[cut..]])
            .into_iter().flat_map(|out| out.prod_points).collect();
        assert_eq!(found, want, "cut at {cut}");
    }
}

#[test]
fn large_lists_capture_span_and_closing_ring_invariantly_across_chunk_splits() {
    // Extruded ring: 16 base points at z=0, 17 roof points at z=15.
    let base_ring = "(0.,0.,0.),".repeat(16);
    let roof_ring = "(10.,20.,15.),".repeat(16);
    let prism = format!("({base_ring}{roof_ring}(10.,20.,15.)),$");
    let prism_src = format!("{SHARED}{}", object(10, &prism).concat());
    let prism_want = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 10.0, 20.0, 15.0];
    for width in [1, 7, 64, prism_src.len()] {
        let parts: Vec<&str> = prism_src.as_bytes().chunks(width).map(|c| std::str::from_utf8(c).unwrap()).collect();
        let found: Vec<f32> = scan(&parts).into_iter().flat_map(|out| out.prod_points).collect();
        assert_eq!(found, prism_want, "extruded ring in pushes of {width} bytes");
    }

    // A long list with a single extreme vertex between a comment and a long suffix.
    let near = "(0.,0.,0.),".repeat(2500);
    let far = "(2500.,1.,0.),";
    let list_body = format!("({near}/*(9999.,9999.,9999.)*/{far}{near}(1.,1.,1.)),('it''s (8888.,8888.,8888.)','b;')");
    let span_src = format!("{SHARED}{}", object(10, &list_body).concat());
    let span_want = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2500.0, 1.0, 1.0];
    assert_eq!(points(&span_src), span_want);
    for width in [7, 131, 4096] {
        let parts: Vec<&str> = span_src.as_bytes().chunks(width).map(|c| std::str::from_utf8(c).unwrap()).collect();
        let found: Vec<f32> = scan(&parts).into_iter().flat_map(|out| out.prod_points).collect();
        assert_eq!(found, span_want, "large span in pushes of {width} bytes");
    }
}

#[test]
fn a_new_record_with_the_same_number_replaces_the_old_one() {
    let first = format!("{SHARED}{}{}{}", list(10, LIST), faces(11, 10), shape(12, 11));
    for (again, want) in [
        (list(10, "((7.,7.,7.))"), Some([7.0; 9])),
        (list(10, "$"), None),
        (format!("{}{}", list(20, "((6.,6.,6.))"), faces(11, 20)), Some([6.0; 9])),
        ("#11=IFCEXTRUDEDAREASOLID(#41,#2,#42,1.);".into(), None),
        ("#10=IFCDIRECTION((0.,0.,1.));".into(), Some(PLACED)), // the list of this number was read
    ] {
        let found = points(&format!("{first}{again}{}", product(14, 13)));
        match want {
            Some(want) => assert_eq!(found, want, "{again}"),
            None => assert!(unknown(&found), "{again}"),
        }
    }
}

#[test]
fn the_newest_lists_survive_whatever_came_before() {
    let mut scanner = UnboundedStreamScanner::new(true);
    scanner.process_chunk_internal(SHARED.as_bytes(), 0, false);
    // Each push ends between the face set and the shape of its last object.
    let (mut offset, mut rest, mut lost) = (1000u64, String::new(), 0);
    for push in 0..60u32 {
        let mut src = std::mem::take(&mut rest);
        for k in 0..1000 {
            let id = 100 + 10 * (push * 1000 + k);
            let [a, b, c, d] = object(id, &format!("(({id}.,1.,2.))"));
            src += &format!("{a}{b}");
            if k == 999 { rest = format!("{c}{d}"); } else { src += &format!("{c}{d}"); }
        }
        let out = scanner.process_chunk_internal(src.as_bytes(), offset, false);
        offset += src.len() as u64;
        lost += out.truncated_record_count;
        for (id, found) in out.col(COL_PROD_IDS).iter().zip(out.prod_points.chunks_exact(9)) {
            assert_eq!(found[0], (id - 4) as f32);
        }
        assert_eq!(out.col(COL_PROD_IDS).len(), if push == 0 { 999 } else { 1000 });
        let kept = &scanner.inner.points;
        assert!(kept.rows.len().max(kept.old_rows.len()) <= super::MAX_KEPT * super::ROW);
    }
    assert_eq!(lost, 0);
}
