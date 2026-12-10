// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::UnboundedStreamScanner;
use ifc_lite_unbounded_scan::wire::{
    COL_AGG_CHILDREN, COL_AGG_PARENTS, COL_BLOCK_LENS, COL_BLOCK_MAX_IDS, COL_BLOCK_MIN_IDS,
    COL_BLOCK_START_HI, COL_BLOCK_START_LO, COL_GUID_IDS, COL_PROD_IDS, COL_PROD_REP_MAP_IDS,
    COL_PROD_UNRESOLVED_PARENT, COL_PROP_KEYS, COL_PROP_VALS, COL_SPATIAL_CONTAIN_COUNTS,
    COL_SPATIAL_CONTAIN_IDS, COL_SPATIAL_NODE_IDS, COL_STYLE_KEYS, COL_STYLE_VALS, COL_VOID_KEYS,
    COL_VOID_VALS,
};
use ifc_lite_unbounded_scan::{SPATIAL_BUILDING, SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_STOREY};

const SAMPLE_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_NAME('test''DATA; #999=IFCWALL();', '2026', ('a'), ('b'), '', '', '');
/* comment with DATA; #888=IFCSLAB(); and **/
MYDATA;
ENDSEC;
DATA;
#10=IFCPROJECT('0123456789abcdefghijkl',$,'Proj''1',$,$,$,$,$,#11);
#11=IFCUNITASSIGNMENT(());
#12=IFCCARTESIANPOINT((100.0,200.0,30.0));
#13=IFCAXIS2PLACEMENT3D(#12,$,$);
#14=IFCLOCALPLACEMENT($,#13);
#15=IFCCARTESIANPOINT((5.0,6.0,0.0));
#16=IFCAXIS2PLACEMENT3D(#15,$,$);
#17=IFCLOCALPLACEMENT(#14,#16);
#20=IFCREPRESENTATIONMAP(#13,#21);
#21=IFCSHAPEREPRESENTATION($,'Body','Brep',(#22));
#22=IFCFACETEDBREP(#23);
#24=IFCMAPPEDITEM(#20,#25);
#26=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#24));
#28=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#29));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#28,#26));
#30=IFCFURNITURE('1123456789abcdefghijkl',$,'Chair''with ; #777=IFCWALL();',$,$,#17,#27,$);
#31=IFCWALL('2123456789abcdefghijkl',$,/* comment ; #666=IFCWALL(); */'Wall',$,$,#17,#27,$);
#32=IFCPROPERTYSET('3123456789abcdefghijkl',$,'Pset_WallCommon',$,());
#33=IFCRELDEFINESBYPROPERTIES('4123456789abcdefghijkl',$,$,$,(#30,#31),#32);
#34=IFCRELVOIDSELEMENT('5123456789abcdefghijkl',$,$,$,#31,#35);
#36=IFCSTYLEDITEM(#22,(#37),$);
#4294967295=IFCCARTESIANPOINT((0.,0.,0.));
#9999999999=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
";

#[test]
fn streaming_scanner_exact_across_tiny_chunks_and_64bit_offsets() {
    let bytes = SAMPLE_IFC.as_bytes();
    let base_64: u64 = 55_000_000_000; // > 50 GiB!

    // Push in adversarial 7-byte chunks splitting DATA;, comments, doubled quotes, and records.
    let mut scanner = UnboundedStreamScanner::new(false);
    let mut total_entities = 0u32;
    let mut oversized = 0u32;
    let mut prop_edges = Vec::new();
    let mut void_edges = Vec::new();
    let mut style_edges = Vec::new();
    let mut guid_ids = Vec::new();
    let mut blocks = Vec::new();
    let mut prod_ids = Vec::new();
    let mut prod_rep_maps = Vec::new();
    let mut prod_xyz = Vec::new();

    for (chunk_idx, piece) in bytes.chunks(7).enumerate() {
        let off = base_64 + (chunk_idx * 7) as u64;
        let out = scanner.process_chunk_internal(piece, off, false);
        total_entities += out.entity_count;
        oversized += out.oversized_id_count;
        for (&k, &v) in out.col(COL_PROP_KEYS).iter().zip(out.col(COL_PROP_VALS)) {
            prop_edges.push((k, v));
        }
        for (&k, &v) in out.col(COL_VOID_KEYS).iter().zip(out.col(COL_VOID_VALS)) {
            void_edges.push((k, v));
        }
        for (&k, &v) in out.col(COL_STYLE_KEYS).iter().zip(out.col(COL_STYLE_VALS)) {
            style_edges.push((k, v));
        }
        guid_ids.extend_from_slice(out.col(COL_GUID_IDS));
        for i in 0..out.col(COL_BLOCK_MIN_IDS).len() {
            let s = u64::from(out.col(COL_BLOCK_START_LO)[i]) | (u64::from(out.col(COL_BLOCK_START_HI)[i]) << 32);
            blocks.push((out.col(COL_BLOCK_MIN_IDS)[i], out.col(COL_BLOCK_MAX_IDS)[i], s, out.col(COL_BLOCK_LENS)[i]));
        }
        prod_ids.extend_from_slice(out.col(COL_PROD_IDS));
        prod_rep_maps.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
        prod_xyz.extend_from_slice(&out.prod_world_xyz);
    }
    let tail = scanner.process_chunk_internal(&[], 0, true);
    assert!(!tail.truncated_eof, "clean ENDSEC must not flag truncated_eof");
    for i in 0..tail.col(COL_BLOCK_MIN_IDS).len() {
        let s = u64::from(tail.col(COL_BLOCK_START_LO)[i]) | (u64::from(tail.col(COL_BLOCK_START_HI)[i]) << 32);
        blocks.push((tail.col(COL_BLOCK_MIN_IDS)[i], tail.col(COL_BLOCK_MAX_IDS)[i], s, tail.col(COL_BLOCK_LENS)[i]));
    }

    // 23 DATA records (header #999, comment #888, string #777, comment #666 MUST NOT be counted).
    assert_eq!(total_entities, 23);
    assert_eq!(oversized, 1, "must explicitly count >u32::MAX id #9999999999");
    assert_eq!(prop_edges, vec![(30, 32), (31, 32)]);
    assert_eq!(void_edges, vec![(31, 35)]);
    assert_eq!(style_edges, vec![(22, 36)]);
    assert!(guid_ids.contains(&10) && guid_ids.contains(&30) && guid_ids.contains(&31));
    assert_eq!(blocks.len(), 2, "#28 before #27 splits monotonic run cleanly");
    assert_eq!(blocks[0].0, 10);
    assert_eq!(blocks[0].1, 28);
    assert_eq!(blocks[1].0, 27);
    assert_eq!(blocks[1].1, u32::MAX);
    assert!(blocks[0].2 > 55_000_000_000, "64-bit block start must preserve offsets > 50 GiB");
    assert_eq!(prod_ids, vec![30, 31]);
    // #27 lists (#28 Axis, #26 MappedBody); scanner must still resolve #20 RepresentationMap.
    assert_eq!(prod_rep_maps, vec![20, 20]);
    // Both #30 and #31 inherit #14 (100,200,30) + #17 (5,6,0) = (105,206,30)
    assert!((prod_xyz[0] - 105.0).abs() < 1e-3);
    assert!((prod_xyz[1] - 206.0).abs() < 1e-3);
    assert!((prod_xyz[2] - 30.0).abs() < 1e-3);
}

#[test]
fn monotonic_run_splits_cleanly_on_tile_root_id_jump() {
    // Mirrors tile-real-ifc: tile 1 prepends #11339587..#11339589 before #5670001..#5670003.
    let ifc = b"DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n#11339587=IFCCARTESIANPOINT((1.,0.,0.));\n#11339589=IFCLOCALPLACEMENT($,#11339587);\n#5670001=IFCCARTESIANPOINT((0.,0.,0.));\n#5670002=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\n";
    let mut scanner = UnboundedStreamScanner::new(false);
    let out = scanner.process_chunk_internal(ifc, 0, false);
    let tail = scanner.process_chunk_internal(&[], 0, true);
    let mut mins = out.col(COL_BLOCK_MIN_IDS).to_vec();
    let mut maxs = out.col(COL_BLOCK_MAX_IDS).to_vec();
    mins.extend_from_slice(tail.col(COL_BLOCK_MIN_IDS));
    maxs.extend_from_slice(tail.col(COL_BLOCK_MAX_IDS));
    assert_eq!(mins, vec![1, 5670001]);
    assert_eq!(maxs, vec![11339589, 5670002]);
}

#[test]
fn extracts_spatial_hierarchy_nodes_aggregates_and_storey_counts() {
    let ifc = "\
DATA;
#1=IFCPROJECT('0123456789abcdefghijkl',$,'Tower''A',$,$,$,$,$,$);
#2=IFCSITE('1123456789abcdefghijkl',$,$,$,$,#10,$,'Main Campus',.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('2123456789abcdefghijkl',$,'Block 1',$,$,#11,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('3123456789abcdefghijkl',$,'Basement',$,$,#12,$,$,.ELEMENT.,-3.5);
#5=IFCBUILDINGSTOREY('4123456789abcdefghijkl',$,'Ground',$,$,#13,$,$,.ELEMENT.,0.0);
#6=IFCRELAGGREGATES('5123456789abcdefghijkl',$,$,$,#1,(#2));
#7=IFCRELAGGREGATES('6123456789abcdefghijkl',$,$,$,#2,(#3));
#8=IFCRELAGGREGATES('7123456789abcdefghijkl',$,$,$,#3,(#4,#5));
#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('8123456789abcdefghijkl',$,$,$,(#100,#101,#102),#4);
#14=IFCRELCONTAINEDINSPATIALSTRUCTURE('9123456789abcdefghijkl',$,$,$,(#103,#104),#4);
#15=IFCRELCONTAINEDINSPATIALSTRUCTURE('a123456789abcdefghijkl',$,$,$,(#200),#5);
ENDSEC;
";
    let mut scanner = UnboundedStreamScanner::new(false);
    let out = scanner.process_chunk_internal(ifc.as_bytes(), 0, true);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[1, 2, 3, 4, 5]);
    assert_eq!(
        out.spatial_node_kinds,
        vec![SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_BUILDING, SPATIAL_STOREY, SPATIAL_STOREY]
    );
    assert_eq!(
        out.spatial_node_names,
        vec!["Tower'A", "Main Campus", "Block 1", "Basement", "Ground"]
    );
    assert!(out.spatial_node_elevations[0].is_nan());
    assert!((out.spatial_node_elevations[3] - (-3.5)).abs() < 1e-9);
    assert!((out.spatial_node_elevations[4] - 0.0).abs() < 1e-9);
    assert_eq!(out.col(COL_AGG_PARENTS), &[1, 2, 3, 3]);
    assert_eq!(out.col(COL_AGG_CHILDREN), &[2, 3, 4, 5]);
    assert_eq!(out.col(COL_SPATIAL_CONTAIN_IDS), &[4, 5]);
    assert_eq!(out.col(COL_SPATIAL_CONTAIN_COUNTS), &[5, 1]);
}

#[test]
fn detects_truncated_eof_and_placement_cycles() {
    // 1. Truncated record at EOF must set truncated_eof = true.
    let mut s1 = UnboundedStreamScanner::new(true);
    let _ = s1.process_chunk_internal(b"#1=IFCWALL('abc", 0, false);
    assert!(s1.process_chunk_internal(&[], 0, true).truncated_eof);

    // 2. Unclosed comment at EOF must set truncated_eof = true.
    let mut s2 = UnboundedStreamScanner::new(true);
    let _ = s2.process_chunk_internal(b"/* unclosed comment", 0, false);
    assert!(s2.process_chunk_internal(&[], 0, true).truncated_eof);

    // 3. Placement self-cycle must terminate and report unresolved parent != 0.
    let cyclic = b"DATA;\n#1=IFCCARTESIANPOINT((1.,2.,3.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT(#3,#2);\n#4=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#3,#99,$);\nENDSEC;\n";
    let mut s3 = UnboundedStreamScanner::new(false);
    let out = s3.process_chunk_internal(cyclic, 0, true);
    assert_eq!(out.col(COL_PROD_IDS), &[4]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[3]);

    // 4. Local placement referencing an absent/evicted axis must report unresolved != 0, never silent identity.
    let missing_axis = b"DATA;\n#3=IFCLOCALPLACEMENT($,#99999);\n#4=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#3,#99,$);\nENDSEC;\n";
    let mut s4 = UnboundedStreamScanner::new(false);
    let out4 = s4.process_chunk_internal(missing_axis, 0, true);
    assert_eq!(out4.col(COL_PROD_IDS), &[4]);
    assert_eq!(out4.col(COL_PROD_UNRESOLVED_PARENT), &[3]);
}

#[test]
fn handles_long_product_names_non_root_guids_multi_item_body_and_huge_spatial_contain() {
    let long_name = "W".repeat(1200);
    // 220,000 elements (> 2.2 MiB single IFCRELCONTAINEDINSPATIALSTRUCTURE record!)
    let mut huge_refs = String::with_capacity(2_400_000);
    for i in 1000..221_000u32 {
        if i > 1000 { huge_refs.push(','); }
        huge_refs.push('#');
        huge_refs.push_str(&i.to_string());
    }
    let ifc = format!(
        "DATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #3=IFCLOCALPLACEMENT($,#2);\n\
         #20=IFCREPRESENTATIONMAP(#2,#21);\n\
         #24=IFCMAPPEDITEM(#20,#25);\n\
         #26=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#24,#99));\n\
         #28=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#29));\n\
         #27=IFCPRODUCTDEFINITIONSHAPE($,$,(#28,#26));\n\
         #30=IFCWALL('0123456789abcdefghijkl',$,'{long_name}',$,$,#3,#27,$);\n\
         #31=IFCPROPERTYENUMERATION('1123456789abcdefghijkl',('A'),$);\n\
         #32=IFCRELCONTAINEDINSPATIALSTRUCTURE('2123456789abcdefghijkl',$,$,$,({huge_refs}),#40);\n\
         ENDSEC;\n"
    );
    let mut scanner = UnboundedStreamScanner::new(false);
    let mut prod_ids = Vec::new();
    let mut prod_rep_maps = Vec::new();
    let mut guid_ids = Vec::new();
    let mut storey40 = 0u32;
    for (idx, piece) in ifc.as_bytes().chunks(65_536).enumerate() {
        let out = scanner.process_chunk_internal(piece, (idx * 65_536) as u64, false);
        prod_ids.extend_from_slice(out.col(COL_PROD_IDS));
        prod_rep_maps.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
        guid_ids.extend_from_slice(out.col(COL_GUID_IDS));
        for (&sid, &cnt) in out.col(COL_SPATIAL_CONTAIN_IDS).iter().zip(out.col(COL_SPATIAL_CONTAIN_COUNTS)) {
            if sid == 40 { storey40 += cnt; }
        }
    }
    let tail = scanner.process_chunk_internal(&[], 0, true);
    assert!(!tail.truncated_eof);
    assert_eq!(prod_ids, vec![30], "1200-byte Name wall must not be truncated before rep slot");
    assert_eq!(prod_rep_maps, vec![20], "multi-item Body (#24,#99) must still resolve repMap #20 over Axis #28");
    assert!(guid_ids.contains(&30) && guid_ids.contains(&32));
    assert!(!guid_ids.contains(&31), "non-IfcRoot IFCPROPERTYENUMERATION must never emit a GUID entry");
    assert_eq!(storey40, 220_000, ">2 MiB IFCRELCONTAINEDINSPATIALSTRUCTURE must stream-count all 220,000 refs");
}

#[test]
fn handles_section_markers_step_escapes_canonical_frames_and_unbounded_rels() {
    // 1. Parameterized DATA headers and comment-separated DATA headers (core header vectors).
    for marker in [
        "DATA;",
        "DATA ;",
        "data;",
        "DATA\n/* c */;",
        "DATA/* c */;",
        "DATA('model',('IFC4'));",
        "Data ( 'm' , ( 'IFC4' ) ) ;",
    ] {
        let ifc = format!(
            "ISO-10303-21;\nHEADER;\nMETADATA;\nFILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\nENDSEC;\n{marker}\n#1=IFCCARTESIANPOINT((0.,0.,0.));\nENDSEC;\n"
        );
        let mut s = UnboundedStreamScanner::new(false);
        let mut count = 0;
        for (idx, piece) in ifc.as_bytes().chunks(5).enumerate() {
            count += s.process_chunk_internal(piece, (idx * 5) as u64, false).entity_count;
        }
        let tail = s.process_chunk_internal(&[], 0, true);
        assert!(!tail.truncated_eof, "marker {marker:?} should finish cleanly");
        assert_eq!(count, 1, "marker {marker:?} must enter DATA and count only #1");
    }

    // 2. Missing ENDSEC or truncated HEADER at EOF must flag truncated_eof in whole-file mode.
    let mut s_unclosed = UnboundedStreamScanner::new(false);
    let _ = s_unclosed.process_chunk_internal(b"DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n", 0, false);
    assert!(s_unclosed.process_chunk_internal(&[], 0, true).truncated_eof, "missing ENDSEC must set truncated_eof");

    let mut s_hdr_only = UnboundedStreamScanner::new(false);
    let _ = s_hdr_only.process_chunk_internal(b"ISO-10303-21;\nHEADER;\n", 0, false);
    assert!(s_hdr_only.process_chunk_internal(&[], 0, true).truncated_eof, "incomplete HEADER without DATA/ENDSEC must set truncated_eof");

    // 2b. A record >256 KiB following a small record gets its own dedicated block.
    let giant_pad = " ".repeat(270_000);
    let giant_ifc = format!(
        "DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCFACETEDBREP({giant_pad}#1);\n#3=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\n"
    );
    let mut s_giant = UnboundedStreamScanner::new(false);
    let out_g = s_giant.process_chunk_internal(giant_ifc.as_bytes(), 0, true);
    assert!(!out_g.truncated_eof);
    assert_eq!(out_g.col(COL_BLOCK_MIN_IDS), &[1, 2, 3], ">256 KiB record #2 must occupy its own block");
    assert_eq!(out_g.col(COL_BLOCK_MAX_IDS), &[1, 2, 3]);

    // 3. STEP string escape decoding in spatial names (Br\X2\00FC\X0\cke -> Brücke)
    //    and canonical Axis2Placement frame for tilted Axis=(4,0,1), RefDirection=$.
    let ifc_frame = "\
DATA;
#1=IFCPROJECT('0123456789abcdefghijkl',$,'Br\\X2\\00FC\\X0\\cke',$,$,$,$,$,$);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((4.,0.,1.));
#4=IFCAXIS2PLACEMENT3D(#2,#3,$);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCCARTESIANPOINT((10.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#8=IFCLOCALPLACEMENT(#5,#7);
#9=IFCWALL('1123456789abcdefghijkl',$,'W',$,$,#8,#99,$);
#10=IFCLOCALPLACEMENT($,$);
#11=IFCWALL('2123456789abcdefghijkl',$,'BadPlace',$,$,#10,#99,$);
#12=IFCCARTESIANPOINT((1.,2.,3.,4.));
#13=IFCAXIS2PLACEMENT3D(#12,$,$);
#14=IFCLOCALPLACEMENT($,#13);
#15=IFCWALL('3123456789abcdefghijkl',$,'BadCoord4',$,$,#14,#99,$);
#16=IFCCARTESIANPOINT((1e400,0.,0.));
#17=IFCAXIS2PLACEMENT3D(#16,$,$);
#18=IFCLOCALPLACEMENT($,#17);
#19=IFCWALL('4123456789abcdefghijkl',$,'BadCoordInf',$,$,#18,#99,$);
ENDSEC;
";
    let mut s_frame = UnboundedStreamScanner::new(false);
    let out_f = s_frame.process_chunk_internal(ifc_frame.as_bytes(), 0, true);
    assert_eq!(out_f.spatial_node_names, vec!["Br\u{FC}cke"]);
    // Canonical Axis2Placement::matrix projects world X onto plane perp to (4,0,1):
    // z = (4,0,1)/sqrt(17), x = (1,0,-4)/sqrt(17) -> local (10,0,0) maps to (10/sqrt(17), 0, -40/sqrt(17)).
    let inv_s17 = 1.0f32 / 17.0f32.sqrt();
    assert_eq!(out_f.col(COL_PROD_IDS), &[9, 11, 15, 19]);
    assert_eq!(out_f.col(COL_PROD_UNRESOLVED_PARENT), &[0, 10, 14, 18], "missing axis, 4D point, and inf point must all be unresolved");
    assert!((out_f.prod_world_xyz[0] - 10.0 * inv_s17).abs() < 1e-3);
    assert!(out_f.prod_world_xyz[1].abs() < 1e-3);
    assert!((out_f.prod_world_xyz[2] - (-40.0 * inv_s17)).abs() < 1e-3);

    // 4. Forward-referenced IFCMAPPEDITEM & IFCSHAPEREPRESENTATION + giant Description + huge streamed rels.
    let huge_desc = "D".repeat(20_000);
    let mut big_prop_refs = String::with_capacity(1_100_000);
    for i in 100..100_100u32 {
        if i > 100 { big_prop_refs.push(','); }
        big_prop_refs.push('#');
        big_prop_refs.push_str(&i.to_string());
    }
    let ifc_big = format!(
        "DATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #3=IFCLOCALPLACEMENT($,#2);\n\
         #27=IFCPRODUCTDEFINITIONSHAPE($,$,(#28,#26));\n\
         #28=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#29));\n\
         #26=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#99,#24));\n\
         #24=IFCMAPPEDITEM(#20,#25);\n\
         #20=IFCREPRESENTATIONMAP(#2,#21);\n\
         #30=IFCWALL('0123456789abcdefghijkl',$,'W','{huge_desc}',$,#3,#27,$);\n\
         #40=IFCRELDEFINESBYPROPERTIES('1123456789abcdefghijkl',$,$,$,({big_prop_refs}),#50);\n\
         #41=IFCRELAGGREGATES('2123456789abcdefghijkl',$,$,$,#60,({big_prop_refs}));\n\
         ENDSEC;\n"
    );
    let mut s_big = UnboundedStreamScanner::new(false);
    let mut prop_count = 0usize;
    let mut agg_count = 0usize;
    let mut prod_ids = Vec::new();
    let mut prod_maps = Vec::new();
    let mut trunc_recs = 0u32;
    for (idx, piece) in ifc_big.as_bytes().chunks(65_536).enumerate() {
        let out = s_big.process_chunk_internal(piece, (idx * 65_536) as u64, false);
        prop_count += out.col(COL_PROP_KEYS).len();
        agg_count += out.col(COL_AGG_CHILDREN).len();
        prod_ids.extend_from_slice(out.col(COL_PROD_IDS));
        prod_maps.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
        trunc_recs += out.truncated_record_count;
    }
    let tail_big = s_big.process_chunk_internal(&[], 0, true);
    assert!(!tail_big.truncated_eof);
    assert_eq!(trunc_recs, 0, "huge description and 100k-ref rels must stream without truncation");
    assert_eq!(prod_ids, vec![30], "20KB Description must not drop product");
    assert_eq!(prod_maps, vec![20], "forward-referenced #26/#24 must still resolve #20");
    assert_eq!(prop_count, 100_000, "100,000-element IFCRELDEFINESBYPROPERTIES must emit all edges");
    assert_eq!(agg_count, 100_000, "100,000-element IFCRELAGGREGATES must emit all edges");

    // 5. Fallback to shared_placements when point_spans is evicted between chunks.
    let mut s_evict = UnboundedStreamScanner::new(false);
    let mut chunk1 = String::from("DATA;\n#1=IFCCARTESIANPOINT((7.,8.,9.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n");
    for i in 10..33_000u32 {
        chunk1.push_str(&format!("#{i}=IFCCARTESIANPOINT((0.,0.,0.));\n"));
    }
    let _ = s_evict.process_chunk_internal(chunk1.as_bytes(), 0, false);
    let chunk2 = b"#50000=IFCWALL('5123456789abcdefghijkl',$,'AfterEvict',$,$,#3,#99,$);\nENDSEC;\n";
    let out2 = s_evict.process_chunk_internal(chunk2, chunk1.len() as u64, true);
    assert_eq!(out2.col(COL_PROD_IDS), &[50000]);
    assert_eq!(out2.col(COL_PROD_UNRESOLVED_PARENT), &[0], "shared placement must resolve after point_spans eviction");
    assert!((out2.prod_world_xyz[0] - 7.0).abs() < 1e-3);
    assert!((out2.prod_world_xyz[1] - 8.0).abs() < 1e-3);
    assert!((out2.prod_world_xyz[2] - 9.0).abs() < 1e-3);

    // 6. Explicitly report truncated_record_count when a non-skipped record exceeds its body cap
    //    or when a single record's byte span overflows u32::MAX (>4 GiB).
    let huge_non_string = format!("DATA;\n#1=IFCCARTESIANPOINT(({}));\nENDSEC;\n", "0.,".repeat(80));
    let mut s_trunc = UnboundedStreamScanner::new(false);
    let out_trunc = s_trunc.process_chunk_internal(huge_non_string.as_bytes(), 0, true);
    assert_eq!(out_trunc.truncated_record_count, 1, "oversized non-skipped record must increment truncated_record_count");

    let mut s_4g = UnboundedStreamScanner::new(false);
    let _ = s_4g.process_chunk_internal(b"DATA;\n#1=IFCFACETEDBREP(", 0, false);
    let out_4g = s_4g.process_chunk_internal(b"#2);\nENDSEC;\n", 5_000_000_000, true);
    assert_eq!(out_4g.truncated_record_count, 1, ">4 GiB single record saturating u32 block length must set truncated_record_count");
}
