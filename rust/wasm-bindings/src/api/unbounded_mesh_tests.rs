// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{pack_tile_instances, IfcAPI};
use crate::api::unbounded_mesh_pack::{
    append_flat_mesh_paged, encode_oct_normal, pack_canonical_prototype,
    zup_to_yup, zup_world_to_yup_tile_rows, Bounds3, FlatTileBuffers, MAX_PAGE_VERTICES,
};

const STYLED_AND_INSTANCED_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('styled.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCCARTESIANPOINT((10.,20.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,#2,#3);
#8=IFCLOCALPLACEMENT($,#7);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,0.3);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3.0);
#12=IFCCOLOURRGB($,0.9,0.1,0.1);
#13=IFCSURFACESTYLERENDERING(#12,0.,$,$,$,$,$,$,.NOTDEFINED.);
#14=IFCSURFACESTYLE('RedPaint',.BOTH.,(#13));
#15=IFCSTYLEDITEM(#11,(#14),$);
#16=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#18=IFCWALL('0123456789abcdefghijkl',$,'StyledWall',$,$,#5,#17,$);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.1);
#21=IFCEXTRUDEDAREASOLID(#20,#4,#2,2.0);
#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCWINDOW('1123456789abcdefghijkl',$,'GlassWindow',$,$,#8,#23,$);
#25=IFCMATERIAL('Glass');
#26=IFCCOLOURRGB($,0.2,0.5,0.9);
#27=IFCSURFACESTYLERENDERING(#26,0.6,$,$,$,$,$,$,.NOTDEFINED.);
#28=IFCSURFACESTYLE('BlueGlass',.BOTH.,(#27));
#29=IFCSTYLEDITEM($,(#28),$);
#30=IFCSTYLEDREPRESENTATION($,'Style','Material',(#29));
#31=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#30),#25);
#32=IFCRELASSOCIATESMATERIAL('2123456789abcdefghijkl',$,$,$,(#24),#25);
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);
#41=IFCEXTRUDEDAREASOLID(#40,#4,#2,1.0);
#42=IFCCOLOURRGB($,0.1,0.8,0.2);
#43=IFCSURFACESTYLERENDERING(#42,0.,$,$,$,$,$,$,.NOTDEFINED.);
#44=IFCSURFACESTYLE('GreenProto',.BOTH.,(#43));
#45=IFCSTYLEDITEM(#41,(#44),$);
#46=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#41));
#47=IFCREPRESENTATIONMAP(#4,#46);
#48=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#49=IFCMAPPEDITEM(#47,#48);
#50=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#49));
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));
#52=IFCFURNISHINGELEMENT('3123456789abcdefghijkl',$,'Chair',$,$,#8,#51,$);
ENDSEC;
END-ISO-10303-21;
";

// #14048: a parameterised `DATA('name',(schema));` opener, at the start of a
// slice or as a second section coalesced into it, is framing, not damage.
// The '#9=' quoted in a section name must not be read as a declaration.
#[test]
fn sparse_install_accepts_parameterised_and_coalesced_data_sections() {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 65_536);
    let slice = b"DATA('IFC4',('IFC4'));\n#1=IFCCARTESIANPOINT((0.,0.,0.));\nENDSEC;\n\
        DATA ( 'second #9=IFCWALL($);' , /* ed.3 */ ( 'IFC4' ) ) ;\n#2=IFCDIRECTION((0.,0.,1.));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    assert_eq!(api.sparse_install_filtered_raw(slice, &[1, 2, 9], 4096), Ok(2));
    let file = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA('IFC4');\n\
        #3=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\nDATA('b',('IFC4'));\n\
        #4=IFCDIRECTION((1.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n";
    assert_eq!(api.sparse_install_filtered_raw(file, &[3, 4], 0), Ok(2));
    // Still strict: an opener whose list never closes, or a stray keyword.
    for bad in [&b"DATA('x';\n#5=IFCDIRECTION((0.,0.,1.));\n"[..], b"DATAX('x');\n#5=IFCDIRECTION((0.,0.,1.));\n"] {
        assert!(api.sparse_install_filtered_raw(bad, &[5], 8192).is_err());
    }
}

// #14099 review: a ';' before the opener's ')' ends the statement there, so
// the list never closed. Balancing parentheses past it framed `#5` as part of
// the opener and returned Ok(0), silently dropping a requested record. The
// same ';' inside a quoted name, across lines, or in a comment is text.
#[test]
fn sparse_install_rejects_a_terminator_inside_the_data_opener() {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 65_536);
    for bad in [
        &b"DATA('x';\n#5=IFCDIRECTION((0.,0.,1.));\n);\n"[..],
        b"DATA('x',('IFC4';\n#5=IFCDIRECTION((0.,0.,1.));\n));\n",
    ] {
        assert!(api.sparse_install_filtered_raw(bad, &[5], 8192).is_err(), "{}", String::from_utf8_lossy(bad));
    }
    let good = b"DATA('a;b',\n  /* c; d */ ('IFC4'));\n#5=IFCDIRECTION((0.,0.,1.));\nENDSEC;\n";
    assert_eq!(api.sparse_install_filtered_raw(good, &[5], 8192), Ok(1));
}

#[test]
fn sparse_install_filtered_handles_unsorted_ids_and_missing_session() {
    let api = IfcAPI::new();
    let bytes = STYLED_AND_INSTANCED_IFC.as_bytes();
    // Without sparseBegin, installing must error rather than looking like a successful 0-record install.
    assert!(api.sparse_install_filtered_raw(bytes, &[18, 1], 0).is_err());
    assert!(api.sparse_install_filtered_raw(&[], &[], 0).is_err());

    api.sparse_begin(Vec::new(), 65_536);
    // Active session with no matching IDs returns Ok(0).
    assert_eq!(api.sparse_install_filtered_raw(bytes, &[99999], 0).unwrap(), 0);
    // Requesting an uninstalled product immediately after sparseBegin must report it missing.
    let missing_res = api
        .mesh_unbounded_tile_sparse_raw(
            &[18], 1.0, [0.0; 3], false, [0.0; 3], &[], &[], &[], &[], &[], None, &[], &[],
        )
        .expect("missing-product call returns explicit missing list");
    assert_eq!(missing_res.missing_product_ids, vec![18]);
    assert!(api.sparse_take_misses().contains(&18));

    // Unsorted duplicate list must install both #1 and #18, and re-installing them returns 0.
    let installed = api.sparse_install_filtered_raw(bytes, &[18, 1, 18, 99999], 0).unwrap();
    assert_eq!(installed, 2);
    assert_eq!(api.sparse_install_filtered_raw(bytes, &[18, 1], 0).unwrap(), 0, "re-installing already-present IDs must return 0");
    api.sparse_end_tile();

    // Installed but undecodable product record must be reported in failed_product_ids, not silently skipped.
    let malformed = b"DATA;\n#18=IFCWALL(@@@);\nENDSEC;\n";
    assert_eq!(api.sparse_install_filtered_raw(malformed, &[18], 0).unwrap(), 1);
    let fail_res = api
        .mesh_unbounded_tile_sparse_raw(
            &[18], 1.0, [0.0; 3], false, [0.0; 3], &[], &[], &[], &[], &[], None, &[], &[],
        )
        .expect("malformed product call returns explicit failed_product_ids");
    assert!(fail_res.missing_product_ids.is_empty());
    assert_eq!(fail_res.failed_product_ids, vec![18]);
    api.sparse_end_tile();
}

// #14994: the site only supplies a bounding box, so its absence from the
// triangle pages must not make a good tile incomplete or change its bounds.
#[test]
fn unplaced_box_is_empty_but_a_dangling_shape_child_fails() {
    let records = "#53=IFCBOUNDINGBOX(#1,1.,1.,1.);
#54=IFCSHAPEREPRESENTATION($,'Box','BoundingBox',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#56=IFCSITE('s',$,'Box only',$,$,$,#55,$,.ELEMENT.,$,$,$,$,$);
#57=IFCPRODUCTDEFINITIONSHAPE($,$,(#888));
#58=IFCWALL('w',$,'Dangling child',$,$,$,#57,$);
#59=IFCWALL('a',$,'Solid',$,$,$,#17,$);
#60=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#889));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCWALL('b',$,'Dangling item',$,$,$,#61,$);
#63=IFCWALL('c',$,'Placed box',$,$,#5,#55,$);
#64=IFCWALL('d',$,'Placed dangling child',$,$,#5,#57,$);
#65=IFCWALL('e',$,'Placed dangling item',$,$,#5,#61,$);
ENDSEC;";
    let src = STYLED_AND_INSTANCED_IFC.replace("ENDSEC;\nEND-ISO", &format!("{records}\nEND-ISO"));
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 128 * 1024);
    api.sparse_install_filtered_raw(src.as_bytes(), &(1..=65).collect::<Vec<_>>(), 0).unwrap();
    let mesh = |ids: &[u32]| api.mesh_unbounded_tile_sparse_raw(
        ids, 1.0, [0.0; 3], false, [0.0; 3], &[], &[], &[], &[], &[], None, &[], &[],
    ).unwrap();
    let solid = mesh(&[59]);
    assert!(solid.flat_triangles > 0 && solid.bounds.valid);
    let mixed = mesh(&[56, 59]);
    assert!(mixed.failed_product_ids.is_empty(), "{:?}", mixed.failed_product_ids);
    assert!(mixed.missing_product_ids.is_empty());
    assert_eq!(mixed.flat_triangles, solid.flat_triangles);
    assert_eq!(mixed.bounds.min, solid.bounds.min);
    assert_eq!(mixed.bounds.max, solid.bounds.max);
    let empty = mesh(&[56]);
    assert!(!empty.bounds.valid && empty.failed_product_ids.is_empty());
    assert_eq!((empty.flat_triangles, empty.instance_count), (0, 0));
    assert_eq!(mesh(&[56, 58, 62]).failed_product_ids, [58, 62]);
    assert_eq!(mesh(&[63, 64, 65]).failed_product_ids, [64, 65]);
    api.sparse_end_tile();
    api.sparse_end();
}

// #14994: a healthy mapped occurrence must not hide its undrawable neighbours
// or be counted as a failure itself just because it emits no flat triangles.
#[test]
fn unplaced_tile_reports_broken_products_beside_a_typed_instance() {
    let records = "#53=IFCCARTESIANPOINT((8000.,0.,0.));
#54=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#53,1.,$);
#55=IFCMAPPEDITEM(#47,#54);
#56=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#55));
#57=IFCPRODUCTDEFINITIONSHAPE($,$,(#56));
#58=IFCFURNITURETYPE('t',$,'Chair',$,$,$,(#47),$,$,.NOTDEFINED.,.CHAIR.);
#59=IFCFURNITURE('a',$,'Mapped',$,$,$,#57,$,.CHAIR.);
#60=IFCRELDEFINESBYTYPE('r',$,$,$,(#59),#58);
#61=IFCLOCALPLACEMENT(#61,#4);
#62=IFCWALL('b',$,'Cycle',$,$,#61,#17,$);
#63=IFCWALL('c',$,'Missing placement',$,$,#777,#17,$);
#64=IFCWALL('d',$,'Missing shape',$,$,$,#888,$);
#65=IFCWALL('e',$,'Missing parent',$,$,#66,#17,$);
#66=IFCLOCALPLACEMENT(#777,#7);
ENDSEC;";
    let src = STYLED_AND_INSTANCED_IFC.replace("ENDSEC;\nEND-ISO", &format!("{records}\nEND-ISO"));
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 128 * 1024);
    let ids: Vec<u32> = (1..=66).collect();
    api.sparse_install_filtered_raw(src.as_bytes(), &ids, 0).unwrap();
    let tile = api.mesh_unbounded_tile_sparse_raw(
        &[59, 62, 63, 64, 65], 1.0, [0.0; 3], false, [0.0; 3],
        &[], &[], &[], &[], &[], None, &[47], &[],
    ).unwrap();
    assert_eq!(tile.failed_product_ids, [62, 63, 64, 65]);
    assert!(tile.missing_product_ids.is_empty());
    assert_eq!(tile.flat_triangles, 0);
    assert_eq!(tile.instance_count, 1);
    assert_eq!(tile.bounds.min[0], 7999.75);
    assert_eq!(tile.bounds.max[0], 8000.25);
    api.sparse_end_tile();
    api.sparse_end();
}

#[test]
fn meshes_authored_styles_material_transparency_and_single_instance_repmap() {
    let api = IfcAPI::new();
    let bytes = STYLED_AND_INSTANCED_IFC.as_bytes();
    api.sparse_begin(Vec::new(), 128 * 1024);

    let all_ids: Vec<u32> = (1..=52).collect();
    assert!(api.sparse_install_filtered_raw(bytes, &all_ids, 0).unwrap() >= 35);

    let res = api
        .mesh_unbounded_tile_sparse_raw(
            &[18, 24, 52],
            1.0,
            [1000.0, 2000.0, 0.0], true,
            [0.0, 0.0, 0.0],
            &[], &[], &[],
            &[], &[],
            None,
            &[47],
            &[],
        )
        .expect("sparse tile mesh must succeed");

    // 1. Authored IfcStyledItem on #18 wall must emit red (0.9, 0.1, 0.1, 1.0) into opaque pages.
    let wall_idx = res.product_ids.iter().position(|&id| id == 18).expect("wall #18 meshed");
    assert_eq!(res.product_colors[wall_idx], u32::from_le_bytes([230, 26, 26, 255]));
    assert!(!res.opaque_pages.is_empty(), "opaque wall must populate opaque_pages");

    // 2. Authored material transparency on #24 window (0.2, 0.5, 0.9, 0.4) must route to transparent pages
    //    with exact RGBA byte ordering [R=51, G=128, B=230, A=102] (all 4 channels distinct).
    let win_idx = res.product_ids.iter().position(|&id| id == 24).expect("window #24 meshed");
    assert_eq!(res.product_colors[win_idx], u32::from_le_bytes([51, 128, 230, 102]));
    assert!(!res.trans_pages.is_empty(), "translucent glass must populate trans_pages");
    let page_tris: u32 = res.opaque_pages.iter().chain(&res.trans_pages).map(|p| (p.indices.len() / 3) as u32).sum();
    assert_eq!(res.flat_triangles, page_tris, "flat_triangles must equal emitted page triangle count");

    // 3. Single-occurrence IfcRepresentationMap #47 under RTC shift must still instance (count == 1).
    assert_eq!(res.instance_count, 1);
    assert_eq!(res.new_protos.len(), 1);
    let proto_a_hash = [res.new_protos[0].content_hash_lo, res.new_protos[0].content_hash_hi];
    assert_eq!(res.new_protos[0].rep_map_id, 47);
    let grp = res.inst_groups.iter().find(|g| g.rep_map_id == 47).expect("instance group for repMap #47");
    assert_eq!([grp.content_hash_lo, grp.content_hash_hi], proto_a_hash);
    let inst_bytes = &grp.instances;
    assert_eq!(inst_bytes.len(), 56);
    let inst_rgba = u32::from_le_bytes(inst_bytes[48..52].try_into().unwrap());
    let inst_id = u32::from_le_bytes(inst_bytes[52..56].try_into().unwrap());
    assert_eq!(inst_id, 52);
    assert_eq!(inst_rgba, u32::from_le_bytes([26, 204, 51, 255]));

    // 4. Re-meshing identical geometry with its content hash in `built_proto_hashes` omits prototype bytes.
    let res2 = api
        .mesh_unbounded_tile_sparse_raw(
            &[52],
            1.0,
            [0.0, 0.0, 0.0], false,
            [0.0, 0.0, 0.0],
            &[], &[], &[],
            &[], &[],
            None,
            &[47],
            &proto_a_hash,
        )
        .expect("second tile mesh must succeed");
    assert_eq!(res2.instance_count, 1);
    assert!(res2.new_protos.is_empty(), "already-built content hash must not resend prototype bytes");
    assert_eq!([res2.inst_groups[0].content_hash_lo, res2.inst_groups[0].content_hash_hi], proto_a_hash);
    api.sparse_end_tile();

    // 5. File B reusing the same file-local repMapId #47 with DIFFERENT geometry must NOT be
    //    suppressed by File A's `built_proto_hashes`; it must emit B's prototype with its own hash.
    let file_b = STYLED_AND_INSTANCED_IFC.replace("0.5,0.5", "1.7,0.9");
    assert!(api.sparse_install_filtered_raw(file_b.as_bytes(), &all_ids, 0).unwrap() >= 35);
    let res_b = api
        .mesh_unbounded_tile_sparse_raw(
            &[52],
            1.0,
            [0.0, 0.0, 0.0], false,
            [0.0, 0.0, 0.0],
            &[], &[], &[],
            &[], &[],
            None,
            &[47],
            &proto_a_hash,
        )
        .expect("file B mesh with colliding repMapId #47 must succeed");
    assert_eq!(res_b.instance_count, 1);
    assert_eq!(res_b.new_protos.len(), 1, "different geometry sharing repMapId #47 must still emit its prototype");
    let proto_b_hash = [res_b.new_protos[0].content_hash_lo, res_b.new_protos[0].content_hash_hi];
    assert_ne!(proto_b_hash, proto_a_hash);
    assert_eq!([res_b.inst_groups[0].content_hash_lo, res_b.inst_groups[0].content_hash_hi], proto_b_hash);

    api.sparse_end_tile();
}

// #13382: both paging paths must agree on vertex bytes, even with partial input.
#[test]
fn flat_paging_keeps_triangle_order_and_discards_incomplete_attributes() {
    use crate::api::unbounded_mesh_pack::FLAT_VERTEX_BYTES;

    let positions = [1., 2., 3., 4., 5., 6., 7., 8., 9.];
    let mut oversized = vec![0.; (MAX_PAGE_VERTICES + 1) * 3];
    oversized[..9].copy_from_slice(&positions);
    let mut partial = positions.to_vec();
    partial.extend_from_slice(&[99., 98.]);
    let short_normals = [1., 0., 0., 0., 1., 0., 1., 1.];
    let indices = [0, 1, u32::MAX, 2, 0, 1, 0, 1];
    let pack = |coords: &[f32], normals: &[f32]| {
        let mut pages = Vec::new();
        let mut bounds = Bounds3::empty();
        let emitted = append_flat_mesh_paged(
            coords, normals, &indices, [0.; 3], 17, [0.; 3], &mut pages, &mut bounds,
        );
        assert_eq!(emitted, 1);
        assert_eq!(bounds.min, [1., 3., -8.]);
        assert_eq!(bounds.max, [7., 9., -2.]);
        let [page] = pages.as_slice() else { panic!("expected exactly one page") };
        assert_eq!(page.vertex_count, 3);
        let (vertices, tail) = page.vertices.as_chunks::<FLAT_VERTEX_BYTES>();
        assert!(tail.is_empty());
        page.indices.iter().map(|&i| vertices[usize::from(i)]).collect::<Vec<_>>()
    };
    let expected = pack(&positions, &[]);
    let xs: Vec<_> = expected.iter().map(|v| [v[0], v[1], v[2], v[3]]).collect();
    assert_eq!(xs, [7.0f32, 1.0, 4.0].map(f32::to_le_bytes));
    assert_eq!(pack(&partial, &short_normals), expected);
    assert_eq!(pack(&oversized, &short_normals), expected);

    let normals = [1., 0., 0., 0., 1., 0., 0., 0., -1.];
    let mut full = vec![0.; oversized.len()];
    full[..9].copy_from_slice(&normals);
    let shaded = pack(&positions, &normals);
    assert_ne!(shaded, expected);
    assert_eq!(pack(&oversized, &full), shaded);

    let reference = pack_canonical_prototype(1, &positions, &[], &indices);
    let prototype = pack_canonical_prototype(1, &partial, &short_normals, &indices);
    assert_eq!(prototype.vertices, reference.vertices);
    assert_eq!(prototype.content_hash_lo, reference.content_hash_lo);
    assert_eq!(prototype.content_hash_hi, reference.content_hash_hi);
}

// #13382: filling the last three slots is legal. A rejected triangle cannot roll the page.
#[test]
fn oversized_triangles_fill_then_roll_the_active_page() {
    let mut pages = Vec::new();
    let mut bounds = Bounds3::empty();
    let mut append = |positions: &[f32], indices: &[u32]| {
        append_flat_mesh_paged(
            positions, &[], indices, [0.; 3], 0, [0.; 3], &mut pages, &mut bounds,
        )
    };
    let near_full = vec![0.; (MAX_PAGE_VERTICES - 3) * 3];
    let oversized = vec![0.; (MAX_PAGE_VERTICES + 1) * 3];
    assert_eq!(append(&near_full, &[0, 1, 2]), 1);
    assert_eq!(append(&oversized, &[0, 1, 2]), 1);
    assert_eq!(append(&oversized, &[0, 1, u32::MAX]), 0);
    assert_eq!(pages.len(), 1);
    assert_eq!(pages[0].vertex_count, MAX_PAGE_VERTICES);
    assert_eq!(pages[0].indices, [0, 1, 2, 65532, 65533, 65534]);

    let emitted = append_flat_mesh_paged(
        &oversized, &[], &[0, 1, 2], [0.; 3], 0, [0.; 3], &mut pages, &mut bounds,
    );
    assert_eq!(emitted, 1);
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[1].vertex_count, 3);
    assert_eq!(pages[1].indices, [0, 1, 2]);
}

#[test]
fn zup_to_yup_conjugation_and_oversized_mesh_paging_are_exact() {
    let id_m = [
        1.0, 0.0, 0.0, 10.0,
        0.0, 1.0, 0.0, 20.0,
        0.0, 0.0, 1.0, 30.0,
        0.0, 0.0, 0.0, 1.0,
    ];
    let rows = zup_world_to_yup_tile_rows(&id_m, [0.0; 3], [0.0; 3], [1.0, 2.0, 3.0]);
    assert_eq!(rows, [1.0, 0.0, 0.0, 9.0, 0.0, 1.0, 0.0, 28.0, 0.0, 0.0, 1.0, -23.0]);

    let rot_z = [
        0.0, -1.0, 0.0, 0.0,
        1.0, 0.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ];
    let r = zup_world_to_yup_tile_rows(&rot_z, [0.0; 3], [0.0; 3], [0.0; 3]);
    assert!((r[0]).abs() < 1e-6 && (r[4]).abs() < 1e-6 && (r[8] - (-1.0)).abs() < 1e-6);
    assert_ne!(encode_oct_normal(0.0, 1.0, 0.0), encode_oct_normal(0.0, -1.0, 0.0));

    // Oversized mesh (> MAX_PAGE_VERTICES) must split cleanly across multiple u16 pages.
    let vcount = MAX_PAGE_VERTICES + 5;
    let positions = vec![1.0f32; vcount * 3];
    let normals = vec![0.0f32; vcount * 3];
    let mut indices = Vec::with_capacity(22_000 * 3);
    for t in 0..22_000u32 {
        indices.push((t * 3) % (vcount as u32));
        indices.push((t * 3 + 1) % (vcount as u32));
        indices.push((t * 3 + 2) % (vcount as u32));
    }
    let mut pages = Vec::new();
    let mut bounds = Bounds3::empty();
    append_flat_mesh_paged(&positions, &normals, &indices, [0.0; 3], 7, [0.0; 3], &mut pages, &mut bounds);
    assert!(pages.len() >= 2, "oversized mesh must spill across multiple u16 pages");
    assert!(pages.iter().all(|p| p.vertex_count <= MAX_PAGE_VERTICES));

    // Non-zero mesh.origin must be added in f64 before Z-up -> Y-up conversion and tile_origin_yup subtraction.
    let mut orig_pages = Vec::new();
    let mut orig_bounds = Bounds3::empty();
    append_flat_mesh_paged(
        &[1.0, 2.0, 3.0, 2.0, 2.0, 3.0, 1.0, 3.0, 3.0],
        &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
        &[0, 1, 2],
        [100_000.0, 200_000.0, 50.0],
        0,
        [100_000.0, 50.0, -200_000.0],
        &mut orig_pages,
        &mut orig_bounds,
    );
    let v0x = f32::from_le_bytes(orig_pages[0].vertices[0..4].try_into().unwrap());
    let v0y = f32::from_le_bytes(orig_pages[0].vertices[4..8].try_into().unwrap());
    let v0z = f32::from_le_bytes(orig_pages[0].vertices[8..12].try_into().unwrap());
    assert!((v0x - 1.0).abs() < 1e-4 && (v0y - 3.0).abs() < 1e-4 && (v0z - (-2.0)).abs() < 1e-4);
    assert!((orig_bounds.min[0] - 100_001.0).abs() < 1e-6);
    assert!((orig_bounds.min[1] - 53.0).abs() < 1e-6);
    assert!((orig_bounds.max[2] - (-200_002.0)).abs() < 1e-6);

    // Prototype content hash must distinguish large >214 km local coords (no i32 saturation)
    // and must distinguish identical positions with different normals.
    let p_500k = pack_canonical_prototype(1, &[500_000.0, 0.0, 0.0, 500_001.0, 0.0, 0.0, 500_000.0, 1.0, 0.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1, 2]);
    let p_600k = pack_canonical_prototype(2, &[600_000.0, 0.0, 0.0, 600_001.0, 0.0, 0.0, 600_000.0, 1.0, 0.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1, 2]);
    assert_ne!((p_500k.content_hash_lo, p_500k.content_hash_hi), (p_600k.content_hash_lo, p_600k.content_hash_hi), "500km vs 600km prototypes must not hash-collide");
    let p_norm_a = pack_canonical_prototype(3, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1, 2]);
    let p_norm_b = pack_canonical_prototype(4, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], &[0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0], &[0, 1, 2]);
    assert_ne!((p_norm_a.content_hash_lo, p_norm_a.content_hash_hi), (p_norm_b.content_hash_lo, p_norm_b.content_hash_hi), "prototypes with distinct normals must not hash-collide");

    // Prototype content hash must distinguish sub-0.1 mm vertex differences (exact emitted-byte hash)
    // while canonicalizing -0.0 and +0.0 to the same emitted bytes and hash.
    let p_fine_a = pack_canonical_prototype(5, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1, 2]);
    let p_fine_b = pack_canonical_prototype(6, &[0.00004, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1, 2]);
    assert_ne!(p_fine_a.vertices, p_fine_b.vertices);
    assert_ne!((p_fine_a.content_hash_lo, p_fine_a.content_hash_hi), (p_fine_b.content_hash_lo, p_fine_b.content_hash_hi), "0.00004 m vertex difference must not hash-collide");
    let p_neg_zero = pack_canonical_prototype(7, &[-0.0, -0.0, -0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1, 2]);
    assert_eq!(p_fine_a.vertices, p_neg_zero.vertices);
    assert_eq!((p_fine_a.content_hash_lo, p_fine_a.content_hash_hi), (p_neg_zero.content_hash_lo, p_neg_zero.content_hash_hi));

    // Non-finite prototype vertices must not produce NaN/Inf local bounds.
    let proto = pack_canonical_prototype(99, &[f32::NAN, f32::INFINITY, 0.0], &[], &[0, 0, 0]);
    assert_eq!(proto.local_min, [0.0; 3]);
    assert_eq!(proto.local_max, [0.0; 3]);

    // Out-of-range triangle indices must not inflate flat_triangles or allocate empty pages (#13170).
    let tri_pos = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let tri_norm = [0.0f32, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let mut flat = FlatTileBuffers::new();
    let mut oob_bounds = Bounds3::empty();
    assert_eq!(
        flat.append_mesh(18, [1.0, 0.0, 0.0, 1.0], &tri_pos, &tri_norm, &[0, 1, 3], [0.0; 3], [0.0; 3], &mut oob_bounds),
        0
    );
    assert_eq!(flat.flat_triangles, 0, "rejected out-of-range triangle must report 0 flat_triangles");
    assert!(flat.opaque_pages.is_empty() && flat.product_ids.is_empty() && !oob_bounds.valid);
    assert_eq!(
        flat.append_mesh(18, [1.0, 0.0, 0.0, 1.0], &tri_pos, &tri_norm, &[0, 1, 2, 0, 1, 3], [0.0; 3], [0.0; 3], &mut oob_bounds),
        1
    );
    assert_eq!(flat.flat_triangles, 1);
    assert_eq!(flat.opaque_pages.len(), 1);
    assert_eq!(flat.opaque_pages[0].indices.len(), 3);
    assert_eq!(flat.product_ids, vec![18]);

    // Oversized mesh with only out-of-range indices must emit 0 triangles and allocate no pages.
    let mut oob_over_pages = Vec::new();
    let mut oob_over_bounds = Bounds3::empty();
    let oob_idx = [0u32, 1, vcount as u32, 0, 1, 2];
    let over_emitted = append_flat_mesh_paged(
        &positions, &normals, &oob_idx, [0.0; 3], 0, [0.0; 3], &mut oob_over_pages, &mut oob_over_bounds,
    );
    assert_eq!(over_emitted, 1);
    assert_eq!(oob_over_pages.len(), 1);
    assert_eq!(oob_over_pages[0].indices.len(), 3);
}

#[test]
fn instanced_source_with_nonzero_origin_matches_baked_world_geometry_and_bounds() {
    use ifc_lite_geometry::{bake_source_at_world, Mesh, SharedMappedItemCache};
    use ifc_lite_processing::RawInstanceOccurrence;
    use rustc_hash::FxHashMap;
    use std::sync::{Arc, Mutex};

    // Mapped source carrying a large LV95-style f64 origin (#7690).
    let mut src = Mesh::new();
    src.positions = vec![0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 3.0];
    src.normals = vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    src.indices = vec![0, 1, 2];
    src.origin = [2_600_000.0, 1_200_000.0, 400.0];

    let mut map = FxHashMap::default();
    map.insert(77u32, Arc::new(src.clone()));
    let cache: SharedMappedItemCache = Arc::new(Mutex::new(map));

    // +90° Z rotation plus translation, with RTC offsetting the rotated origin so world coords stay small.
    let world_transform = [
        0.0, -1.0, 0.0, 10.0,
        1.0, 0.0, 0.0, 20.0,
        0.0, 0.0, 1.0, 30.0,
        0.0, 0.0, 0.0, 1.0,
    ];
    let eff_rtc = [-1_200_000.0, 2_600_000.0, 400.0];
    let tile_origin_yup = [5.0, 15.0, -10.0];

    let occ = RawInstanceOccurrence {
        express_id: 500,
        ifc_type: "IfcFurnishingElement".to_string(),
        global_id: None,
        name: None,
        presentation_layer: None,
        color: [0.5, 0.6, 0.7, 1.0],
        rep_identity: 77,
        world_transform,
        geometry_item_id: None,
    };

    let mut bounds = Bounds3::empty();
    let (protos, inst_groups, count) = pack_tile_instances(
        &cache, &[occ], &[], eff_rtc, tile_origin_yup, &mut bounds,
    );
    assert_eq!(count, 1);
    assert_eq!(protos.len(), 1);
    let inst_bytes = &inst_groups.iter().find(|g| g.rep_map_id == 77).expect("instance group for rep 77").instances;
    assert_eq!(inst_bytes.len(), 56);
    let mut rows = [0.0f32; 12];
    for (i, slot) in rows.iter_mut().enumerate() {
        *slot = f32::from_le_bytes(inst_bytes[i * 4..(i + 1) * 4].try_into().unwrap());
    }

    // Compare packed prototype * rows + tile_origin_yup against canonical bake_source_at_world.
    let (baked_pos, _, _) = bake_source_at_world(&src, &world_transform, eff_rtc);
    let mut expected_bounds = Bounds3::empty();
    for v in 0..3 {
        let [ex, ey, ez] = zup_to_yup(
            f64::from(baked_pos[v * 3]),
            f64::from(baked_pos[v * 3 + 1]),
            f64::from(baked_pos[v * 3 + 2]),
        );
        expected_bounds.expand(ex, ey, ez);

        let base = v * 16;
        let lx = f32::from_le_bytes(protos[0].vertices[base..base + 4].try_into().unwrap());
        let ly = f32::from_le_bytes(protos[0].vertices[base + 4..base + 8].try_into().unwrap());
        let lz = f32::from_le_bytes(protos[0].vertices[base + 8..base + 12].try_into().unwrap());
        let wx = f64::from(rows[0] * lx + rows[1] * ly + rows[2] * lz + rows[3]) + tile_origin_yup[0];
        let wy = f64::from(rows[4] * lx + rows[5] * ly + rows[6] * lz + rows[7]) + tile_origin_yup[1];
        let wz = f64::from(rows[8] * lx + rows[9] * ly + rows[10] * lz + rows[11]) + tile_origin_yup[2];
        assert!((wx - ex).abs() < 1e-3, "v{v} x mismatch: {wx} vs {ex}");
        assert!((wy - ey).abs() < 1e-3, "v{v} y mismatch: {wy} vs {ey}");
        assert!((wz - ez).abs() < 1e-3, "v{v} z mismatch: {wz} vs {ez}");
    }
    for axis in 0..3 {
        assert!((bounds.min[axis] - expected_bounds.min[axis]).abs() < 1e-3);
        assert!((bounds.max[axis] - expected_bounds.max[axis]).abs() < 1e-3);
    }
}

#[test]
fn omitted_plane_angle_resolves_from_model_units_and_opening_merge_dedupes() {
    // Radian model with a 90-degree (pi/2 rad) IfcRevolvedAreaSolid: omitting plane_angle_to_radians
    // must resolve 1.0 from IfcUnitAssignment rather than forcing PI/180 (#13170).
    let make_revolved = |unit_block: &str, angle_lit: &str| {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
            #1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);\n\
            {unit_block}\
            #10=IFCCARTESIANPOINT((0.,0.,0.));\n\
            #11=IFCAXIS2PLACEMENT3D(#10,$,$);\n\
            #12=IFCLOCALPLACEMENT($,#11);\n\
            #13=IFCCARTESIANPOINT((2.,0.));\n\
            #14=IFCAXIS2PLACEMENT2D(#13,$);\n\
            #15=IFCRECTANGLEPROFILEDEF(.AREA.,$,#14,0.5,0.5);\n\
            #16=IFCDIRECTION((0.,1.,0.));\n\
            #17=IFCAXIS1PLACEMENT(#10,#16);\n\
            #18=IFCREVOLVEDAREASOLID(#15,#11,#17,{angle_lit});\n\
            #19=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#18));\n\
            #20=IFCPRODUCTDEFINITIONSHAPE($,$,(#19));\n\
            #21=IFCWALL('0000000000000000000021',$,'RevWall',$,$,#12,#20,$);\n\
            ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    let rad_ifc = make_revolved(
        "#2=IFCUNITASSIGNMENT((#3,#4));\n\
         #3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n",
        "1.5707963267948966",
    );
    let deg_ifc = make_revolved(
        "#2=IFCUNITASSIGNMENT((#3,#6));\n\
         #3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
         #4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n\
         #5=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#4);\n\
         #6=IFCCONVERSIONBASEDUNIT(#7,.PLANEANGLEUNIT.,'DEGREE',#5);\n\
         #7=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n",
        "90.",
    );

    let mesh_one = |ifc: &str, explicit_angle: Option<f64>, void_vals: &[u32]| {
        let api = IfcAPI::new();
        api.sparse_begin(Vec::new(), 64 * 1024);
        let ids: Vec<u32> = (1..=25).collect();
        api.sparse_install_filtered_raw(ifc.as_bytes(), &ids, 0).unwrap();
        let vk = if void_vals.is_empty() { vec![] } else { vec![21u32] };
        let vc = if void_vals.is_empty() { vec![] } else { vec![void_vals.len() as u32] };
        let out = api
            .mesh_unbounded_tile_sparse_raw(
                &[21], 1.0, [0.0; 3], false, [0.0; 3],
                &vk, &vc, void_vals, &[], &[], explicit_angle, &[], &[],
            )
            .unwrap();
        api.sparse_end_tile();
        out
    };

    let rad_auto = mesh_one(&rad_ifc, None, &[]);
    let rad_explicit = mesh_one(&rad_ifc, Some(1.0), &[]);
    let deg_auto = mesh_one(&deg_ifc, None, &[999, 999, 1000, 999, 1001]);

    assert!(rad_auto.flat_triangles > 0 && deg_auto.flat_triangles > 0);
    // In Y-up (IFC Z -> Y), a 90-degree revolution around Y moves (x=2, z=0) down to (x=0, z=-2) -> Y-up y=-2.
    assert!(
        (rad_auto.bounds.max[1] - rad_auto.bounds.min[1]) > 1.5,
        "omitted plane_angle on radian model must sweep full 90 deg, got Y span {:?}",
        rad_auto.bounds.max[1] - rad_auto.bounds.min[1]
    );
    for axis in 0..3 {
        assert!((rad_auto.bounds.min[axis] - rad_explicit.bounds.min[axis]).abs() < 1e-4);
        assert!((rad_auto.bounds.max[axis] - rad_explicit.bounds.max[axis]).abs() < 1e-4);
        assert!((deg_auto.bounds.min[axis] - rad_explicit.bounds.min[axis]).abs() < 1e-4);
        assert!((deg_auto.bounds.max[axis] - rad_explicit.bounds.max[axis]).abs() < 1e-4);
    }

    // Empty-arena miss before installing a degree model must NOT poison the omitted plane-angle unit on retry (#13170).
    let retry_api = IfcAPI::new();
    retry_api.sparse_begin(Vec::new(), 64 * 1024);
    let empty_miss = retry_api
        .mesh_unbounded_tile_sparse_raw(&[21], 1.0, [0.0; 3], false, [0.0; 3], &[], &[], &[], &[], &[], None, &[], &[])
        .unwrap();
    assert_eq!(empty_miss.missing_product_ids, vec![21]);
    let ids: Vec<u32> = (1..=25).collect();
    retry_api.sparse_install_filtered_raw(deg_ifc.as_bytes(), &ids, 0).unwrap();
    retry_api.sparse_invalidate_derived();
    let deg_retry = retry_api
        .mesh_unbounded_tile_sparse_raw(&[21], 1.0, [0.0; 3], false, [0.0; 3], &[], &[], &[], &[], &[], None, &[], &[])
        .unwrap();
    assert!(deg_retry.flat_triangles > 0);
    for axis in 0..3 {
        assert!(
            (deg_retry.bounds.min[axis] - rad_explicit.bounds.min[axis]).abs() < 1e-4
                && (deg_retry.bounds.max[axis] - rad_explicit.bounds.max[axis]).abs() < 1e-4,
            "retry after empty-arena miss must resolve degree angle unit, not cached 1.0 rad"
        );
    }
    retry_api.sparse_end_tile();
}

// #13170: measure the packed wall, not just the opening list passed to production.
const WALL_WITH_OPENINGS: &str =
    include_str!("../../../processing/tests/fixtures/issue_2019_wall_two_overlapping_openings.ifc");
// Allow for the exact kernel's 1/65536 m snap grid over the wall's exposed area.
const VOLUME_TOLERANCE: f64 = 32.0 / 65536.0;

fn sparse_wall(source: &str, install_relationship: bool) -> IfcAPI {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 65_536);
    // Install the wall and opening solids A and B, but only the requested relationship.
    let mut ids: Vec<u32> = (1..=70).collect();
    if install_relationship {
        ids.push(80); // #30 -> opening A (#50)
    }
    ids.push(130); // optional authored difference
    api.sparse_install_filtered_raw(source.as_bytes(), &ids, 0).unwrap();
    api
}

fn packed_wall_volume(api: &IfcAPI, openings: &[u32]) -> f64 {
    use crate::api::unbounded_mesh_pack::FLAT_VERTEX_BYTES;
    let hosts: &[u32] = if openings.is_empty() { &[] } else { &[30] };
    let counts = [openings.len() as u32];
    let mesh = api
        .mesh_unbounded_tile_sparse_raw(
            &[30],
            1.0,
            [0.0; 3],
            false,
            [0.0; 3],
            hosts,
            &counts[..hosts.len()],
            openings,
            &[],
            &[],
            None,
            &[],
            &[],
        )
        .unwrap();
    assert!(mesh.missing_product_ids.is_empty() && mesh.failed_product_ids.is_empty());
    assert_eq!(mesh.product_ids, [30]);
    assert_eq!(mesh.opaque_pages.len(), 1);
    let page = &mesh.opaque_pages[0];
    let positions: Vec<f32> = page
        .vertices
        .chunks_exact(FLAT_VERTEX_BYTES)
        .flat_map(|vertex| vertex[..12].chunks_exact(4))
        .map(|word| f32::from_le_bytes(word.try_into().unwrap()))
        .collect();
    let indices: Vec<u32> = page.indices.iter().copied().map(u32::from).collect();
    ifc_lite_testkit::mesh::signed_volume(&positions, &indices).abs()
}

fn check_wall_toggle(install_relationship: bool, openings: &[u32]) {
    let api = sparse_wall(WALL_WITH_OPENINGS, install_relationship);
    let cut = packed_wall_volume(&api, openings);
    // A removes 1 x 0.2 x 1.2 m³. Overlapping B extends the cut beyond A.
    if openings.contains(&70) {
        assert!(cut > 0.0 && cut < 2.16 - VOLUME_TOLERANCE, "combined cut: {cut}");
    } else {
        assert!((cut - 2.16).abs() < VOLUME_TOLERANCE, "single cut: {cut}");
    }
    api.set_skip_voids(true);
    let gross = packed_wall_volume(&api, openings);
    assert!((gross - 2.4).abs() < VOLUME_TOLERANCE, "gross wall: {gross}");
    api.set_skip_voids(false);
    let restored = packed_wall_volume(&api, openings);
    assert!((restored - cut).abs() < VOLUME_TOLERANCE, "restored: {restored}, cut: {cut}");
    api.sparse_end_tile();
}

#[test]
fn sparse_gross_host_skips_arena_openings() {
    check_wall_toggle(true, &[]);
}

#[test]
fn sparse_gross_host_skips_caller_openings() {
    check_wall_toggle(false, &[50]);
}

#[test]
fn sparse_gross_host_skips_both_opening_sources() {
    check_wall_toggle(true, &[70, 70]);
}

#[test]
fn sparse_ordinary_host_merges_openings_once_in_order() {
    let api = IfcAPI::new();
    let source = b"#80=IFCRELVOIDSELEMENT('a',$,$,$,#30,#50);
                   #81=IFCRELVOIDSELEMENT('b',$,$,$,#30,#60);";
    let mut decoder = ifc_lite_core::EntityDecoder::new(source);
    let style = api.resolve_tile_prepass(source, &mut decoder, &[30], &[4], &[60, 70, 70, 40], &[], &[]);
    assert_eq!(style.ctx.borrowed().void_index[&30], [50, 60, 70, 40]);
}

#[test]
fn sparse_gross_host_preserves_authored_boolean_difference() {
    // Use A's solid as an explicit IfcBooleanResult, without any relationship cuts.
    let source = WALL_WITH_OPENINGS
        .replace("'SweptSolid',(#26)", "'CSG',(#130)")
        .replace("ENDSEC;\nEND-ISO", "#130=IFCBOOLEANRESULT(.DIFFERENCE.,#26,#46);\nENDSEC;\nEND-ISO");
    let api = sparse_wall(&source, false);
    api.set_skip_voids(true);
    let volume = packed_wall_volume(&api, &[]);
    assert!((volume - 2.16).abs() < VOLUME_TOLERANCE, "authored difference: {volume}");
    api.sparse_end_tile();
}

// #13170: filtered installation must be atomic even when the cut record isn't wanted.
#[test]
fn cut_step_slices_leave_the_entire_arena_unchanged() {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 0);
    let seed = b"#7=IFCCARTESIANPOINT((7.,0.,0.));";
    api.sparse_install_filtered_raw(seed, &[7], 0).unwrap();
    let before = api.sparse_stats();
    let first = "#1=IFCCARTESIANPOINT((0.,0.,0.));";
    let second = "#2 /* ; */ = IFCMATERIAL('sand; it''s /* red */');";
    let complete = format!("{first}{second}");
    for cut in 1..second.len() {
        let input = &complete.as_bytes()[..first.len() + cut];
        assert!(api.sparse_install_filtered_raw(input, &[1, 2], 128).is_err(), "cut {cut}");
        assert_eq!(api.sparse_stats(), before);
    }
    for bad in ["1=IFCWALL($);", "IFCWALL($);", "(0.,0.));", "*/", "#1=", "#"] {
        let input = format!("{bad}{second}");
        assert!(api.sparse_install_filtered_raw(input.as_bytes(), &[2], 128).is_err(), "{bad}");
    }
    for bad in ["#2", "#2=IFCMATERIAL('x;", "/* ;", "/"] {
        let input = format!("{first}{bad}");
        assert!(api.sparse_install_filtered_raw(input.as_bytes(), &[1], 128).is_err());
    }
    let oversized = format!("{first}#4294967296=IFCMATERIAL('big');");
    let err = api.sparse_install_filtered_raw(oversized.as_bytes(), &[1], 128).unwrap_err();
    assert!(err.contains("32-bit"));
    assert_eq!(api.sparse_stats(), before);
    assert!(api.sparse_install_filtered_raw(first.as_bytes(), &[1], u64::MAX).is_err());
    assert_eq!(api.sparse_stats(), before);
    assert_eq!(api.sparse_expand(&[1, 2, 7], 0), [1, 2]);
    assert_eq!(api.sparse_install_filtered_raw(complete.as_bytes(), &[2, 1], 128).unwrap(), 2);
}

#[test]
fn filtered_slice_limit_refuses_one_oversized_record_before_installation() {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 0);
    let limit = 4 * 1024 * 1024;
    let mut record = b"#1=IFCMATERIAL('".to_vec();
    let suffix = b"');";
    record.resize(limit + 1 - suffix.len(), b'x');
    record.extend_from_slice(suffix);
    let err = api.sparse_install_filtered_raw(&record, &[1], 0).unwrap_err();
    assert!(err.contains("4 MiB"));
    assert_eq!(api.sparse_expand(&[1], 0), [1]);
    record.remove(limit - suffix.len());
    assert_eq!(api.sparse_install_filtered_raw(&record, &[1], 0).unwrap(), 1);
}

#[test]
fn filtered_install_ignores_header_and_comment_decoys_misses_and_duplicates() {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 0);
    let file = STYLED_AND_INSTANCED_IFC.replace("styled.ifc", "#90=IFCWALL($);.ifc")
        .replace("#1=", "/* #91=IFCWALL($); */ #1=");
    let ids = [91, 90, 18, 18, 1];
    assert_eq!(api.sparse_install_filtered_raw(file.as_bytes(), &[90, 91], 0).unwrap(), 0);
    assert_eq!(api.sparse_install_filtered_raw(file.as_bytes(), &ids, 0).unwrap(), 2);
    assert_eq!(api.sparse_install_filtered_raw(file.as_bytes(), &ids, 0).unwrap(), 0);

    let fragment = b"\xEF\xBB\xBF#92=IFCMATERIAL('sand');";
    assert_eq!(api.sparse_install_filtered_raw(fragment, &[92], 0).unwrap(), 1);

    // A fake blue style in the preamble's FILE_NAME must not win over red #15.
    let header = STYLED_AND_INSTANCED_IFC.split_once("#1=").unwrap().0;
    let preamble = header.replace("styled.ifc", "#90=IFCSTYLEDITEM(#11,(#28),$);.ifc");
    api.sparse_begin(preamble.into_bytes(), 0);
    let bom = format!("\u{FEFF}{file}");
    let wanted: Vec<u32> = (1..=32).collect();
    assert!(api.sparse_install_filtered_raw(bom.as_bytes(), &wanted, 128).is_err());
    assert!(api.sparse_install_filtered_raw(bom.as_bytes(), &wanted, 0).unwrap() > 0);
    assert_eq!(mesh_colors(&api, &[18]), [u32::from_le_bytes([230, 26, 26, 255])]);
}

fn mesh_colors(api: &IfcAPI, products: &[u32]) -> Vec<u32> {
    let result = api.mesh_unbounded_tile_sparse_raw(
        products, 1.0, [0.0; 3], false, [0.0; 3], &[], &[], &[], &[], &[], None, &[], &[],
    ).unwrap();
    assert!(result.missing_product_ids.is_empty() && result.failed_product_ids.is_empty());
    products.iter().map(|id| {
        let i = result.product_ids.iter().position(|p| p == id).expect("product meshed");
        result.product_colors[i]
    }).collect()
}

// #13170: the second style has a smaller ID. Cross a low-word rollover as well.
#[test]
fn competing_styles_follow_serial_file_order_in_both_delivery_orders() {
    let file = STYLED_AND_INSTANCED_IFC.replace("#16=", "#9=IFCSTYLEDITEM(#11,(#28),$);\n#16=");
    let mut decoder = ifc_lite_core::EntityDecoder::new(file.as_bytes());
    let serial = IfcAPI::new().resolve_tile_prepass(
        file.as_bytes(), &mut decoder, &[], &[], &[], &[], &[],
    );
    let expected = super::pack_rgba8(serial.style_colors_map[&11]);
    assert_eq!(expected, u32::from_le_bytes([230, 26, 26, 255]));
    let split = file.find("#9=").unwrap();
    let (early, late) = file.as_bytes().split_at(split);
    let boundary = 14_u64 << 32;
    let blocks = [(early, boundary - split as u64), (late, boundary)];
    let ids: Vec<u32> = (1..=32).collect();
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 0);
    for order in [[0, 1], [1, 0]] {
        for i in order {
            let (chunk, base) = blocks[i];
            api.sparse_install_filtered_raw(chunk, &ids, base).unwrap();
        }
        assert_eq!(mesh_colors(&api, &[18]), [expected]);
        api.sparse_end_tile();
    }
}

// #13170: a new tile can reuse both style IDs in a different file order.
#[test]
fn sparse_resets_drop_source_positions_with_the_arena() {
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 0);
    let ids: Vec<u32> = (1..=32).collect();
    let early = STYLED_AND_INSTANCED_IFC.replace("#15=", "#9=IFCSTYLEDITEM(#11,(#28),$);\n#15=");
    let late = STYLED_AND_INSTANCED_IFC.replace("#16=", "#9=IFCSTYLEDITEM(#11,(#28),$);\n#16=");
    let check = |file: &str, color| {
        api.sparse_install_filtered_raw(file.as_bytes(), &ids, 0).unwrap();
        assert_eq!(mesh_colors(&api, &[18]), [u32::from_le_bytes(color)]);
    };
    check(&early, [51, 128, 230, 102]);
    api.sparse_reset();
    check(&late, [230, 26, 26, 255]);
    api.sparse_end_tile();
    check(&early, [51, 128, 230, 102]);
}

// #13170: walk newly installed IDs, exactly as a sparse caller would. A forward
// walk cannot find #15 on #11, #32 on #24 or the material appearance #31 on #25.
#[test]
fn inverse_expansion_restores_authored_wall_color_and_glass_alpha() {
    // Choose a different alpha from IfcWindow's default of 0.4.
    let file = STYLED_AND_INSTANCED_IFC.replace("#26,0.6", "#26,0.75");
    let walk = |inverse: bool| {
        let api = IfcAPI::new();
        api.sparse_begin(Vec::new(), 0);
        if inverse {
            api.sparse_set_inverse_edges(&[11, 24, 25], &[15, 32, 31]);
        }
        let mut frontier = vec![18, 24];
        while !frontier.is_empty() {
            let count = api.sparse_install_filtered_raw(file.as_bytes(), &frontier, 0).unwrap();
            assert_eq!(count as usize, frontier.len());
            frontier = api.sparse_expand(&frontier, u32::MAX);
        }
        mesh_colors(&api, &[18, 24])
    };
    let forward = walk(false);
    let authored = walk(true);
    assert_eq!(authored, [
        u32::from_le_bytes([230, 26, 26, 255]),
        u32::from_le_bytes([51, 128, 230, 64]),
    ]);
    assert_ne!(forward[0], authored[0]);
    assert_ne!(forward[1] >> 24, authored[1] >> 24);
}

// #13165: look up material selects for the occurrence and its type. Only
// install their relationship records after expansion so RelatedObjects
// cannot pull another window into the tile.
fn scanned_window_color(records: &str, window: u32) -> u32 {
    use crate::api::unbounded_scan::{
        wire::{COL_MAT_KEYS, COL_STYLE_KEYS, COL_STYLE_VALS, COL_TYPE_KEYS},
        UnboundedStreamScanner,
    };

    let file = STYLED_AND_INSTANCED_IFC.replace("#26,0.6", "#26,0.75")
        .replace("#32=IFCRELASSOCIATESMATERIAL('2123456789abcdefghijkl',$,$,$,(#24),#25);", records);
    let mut scanner = UnboundedStreamScanner::new(false);
    let out = scanner.process_chunk_internal(file.as_bytes(), 0, true);
    assert!(!out.truncated_eof);
    assert_eq!(out.truncated_record_count, 0);
    let lookup = |column: usize, owner: u32| {
        out.col(column).iter().zip(out.col(column + 1))
            .filter_map(|(&key, &value)| (key == owner).then_some(value)).collect::<Vec<_>>()
    };
    let mut owners = vec![window];
    owners.extend(lookup(COL_TYPE_KEYS, window));
    let mut frontier = owners.clone();
    let mut relations = Vec::new();
    for &owner in &owners {
        frontier.extend(lookup(COL_MAT_KEYS, owner));
        relations.extend(lookup(COL_STYLE_KEYS, owner));
    }
    let (targets, referrers): (Vec<_>, Vec<_>) = out.col(COL_STYLE_KEYS).iter()
        .zip(out.col(COL_STYLE_VALS))
        .filter_map(|(&id, &record)| (!owners.contains(&id)).then_some((id, record)))
        .unzip();
    let api = IfcAPI::new();
    api.sparse_begin(Vec::new(), 0);
    api.sparse_set_inverse_edges(&targets, &referrers);
    let sibling = if window == 24 { 53 } else { 24 };
    for _ in 0..32 {
        assert!(!frontier.contains(&sibling), "unexpected sibling in {frontier:?}");
        let count = api.sparse_install_filtered_raw(file.as_bytes(), &frontier, 0).unwrap();
        assert_eq!(count as usize, frontier.len());
        frontier = api.sparse_expand(&frontier, u32::MAX);
        if frontier.is_empty() {
            let installed = api.sparse_install_filtered_raw(file.as_bytes(), &relations, 0).unwrap();
            assert_eq!(installed as usize, relations.len());
            return mesh_colors(&api, &[window])[0];
        }
    }
    panic!("material fixture exceeded the dependency walk bound");
}

#[test]
fn scanner_edges_recover_multi_hop_material_appearance() {
    for selection in [
        "#33=IFCMATERIALLIST((#25));",
        "#33=IFCMATERIALLAYERSETUSAGE(#34,.AXIS2.,.POSITIVE.,0.,$);\
         #34=IFCMATERIALLAYERSET((#35),$,$);#35=IFCMATERIALLAYER(#25,0.1,$,$,$,$,$);",
        "#33=IFCMATERIALCONSTITUENTSET($,$,(#34));#34=IFCMATERIALCONSTITUENT($,$,#25,$,$);",
    ] {
        let records = format!("#32=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#24),#33);{selection}");
        assert_eq!(scanned_window_color(&records, 24), u32::from_le_bytes([51, 128, 230, 64]), "{selection}");
    }
}

#[test]
fn scanner_edges_preserve_type_inheritance_and_occurrence_precedence() {
    let inherited = "#32=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#33),#25);\
                     #33=IFCWINDOWTYPE('t',$,'Type',$,$,$,$,$,$,$,$);\
                     #34=IFCRELDEFINESBYTYPE('r',$,$,$,(#24,#53),#33);\
                     #53=IFCWINDOW('s',$,'Sibling',$,$,#8,#23,$);";
    let blue = u32::from_le_bytes([51, 128, 230, 64]);
    assert_eq!(scanned_window_color(inherited, 24), blue);
    let direct = "#35=IFCRELASSOCIATESMATERIAL('b',$,$,$,(#24),#36);#36=IFCMATERIAL('Tinted');\
                  #37=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#38),#36);\
                  #38=IFCSTYLEDREPRESENTATION($,'Style','Material',(#39));\
                  #39=IFCSTYLEDITEM($,(#44),$);";
    for combined in [format!("{inherited}{direct}"), format!("{direct}{inherited}")] {
        assert_eq!(scanned_window_color(&combined, 24), u32::from_le_bytes([26, 204, 51, 255]));
        assert_eq!(scanned_window_color(&combined, 53), blue);
    }
}

#[path = "unbounded_mirrored_tests.rs"]
mod mirrored_tests;
