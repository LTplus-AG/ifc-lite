// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::UnboundedStreamScanner;
use crate::api::unbounded_scan_parse::{
    SPATIAL_BUILDING, SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_STOREY,
};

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
        for (&k, &v) in out.prop_keys.iter().zip(&out.prop_vals) {
            prop_edges.push((k, v));
        }
        for (&k, &v) in out.void_keys.iter().zip(&out.void_vals) {
            void_edges.push((k, v));
        }
        for (&k, &v) in out.style_keys.iter().zip(&out.style_vals) {
            style_edges.push((k, v));
        }
        guid_ids.extend_from_slice(&out.guid_ids);
        for i in 0..out.block_min_ids.len() {
            let s = u64::from(out.block_start_lo[i]) | (u64::from(out.block_start_hi[i]) << 32);
            blocks.push((out.block_min_ids[i], out.block_max_ids[i], s, out.block_lens[i]));
        }
        prod_ids.extend_from_slice(&out.prod_ids);
        prod_rep_maps.extend_from_slice(&out.prod_rep_map_ids);
        prod_xyz.extend_from_slice(&out.prod_world_xyz);
    }
    let tail = scanner.process_chunk_internal(&[], 0, true);
    assert!(!tail.truncated_eof, "clean ENDSEC must not flag truncated_eof");
    for i in 0..tail.block_min_ids.len() {
        let s = u64::from(tail.block_start_lo[i]) | (u64::from(tail.block_start_hi[i]) << 32);
        blocks.push((tail.block_min_ids[i], tail.block_max_ids[i], s, tail.block_lens[i]));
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
    let mut out = scanner.process_chunk_internal(ifc, 0, false);
    let tail = scanner.process_chunk_internal(&[], 0, true);
    out.block_min_ids.extend_from_slice(&tail.block_min_ids);
    out.block_max_ids.extend_from_slice(&tail.block_max_ids);
    assert_eq!(out.block_min_ids, vec![1, 5670001]);
    assert_eq!(out.block_max_ids, vec![11339589, 5670002]);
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
    assert_eq!(out.spatial_node_ids, vec![1, 2, 3, 4, 5]);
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
    assert_eq!(out.agg_parents, vec![1, 2, 3, 3]);
    assert_eq!(out.agg_children, vec![2, 3, 4, 5]);
    assert_eq!(out.spatial_contain_ids, vec![4, 5]);
    assert_eq!(out.spatial_contain_counts, vec![5, 1]);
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
    assert_eq!(out.prod_ids, vec![4]);
    assert_eq!(out.prod_unresolved_parent, vec![3]);

    // 4. Local placement referencing an absent/evicted axis must report unresolved != 0, never silent identity.
    let missing_axis = b"DATA;\n#3=IFCLOCALPLACEMENT($,#99999);\n#4=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#3,#99,$);\nENDSEC;\n";
    let mut s4 = UnboundedStreamScanner::new(false);
    let out4 = s4.process_chunk_internal(missing_axis, 0, true);
    assert_eq!(out4.prod_ids, vec![4]);
    assert_eq!(out4.prod_unresolved_parent, vec![3]);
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
        prod_ids.extend_from_slice(&out.prod_ids);
        prod_rep_maps.extend_from_slice(&out.prod_rep_map_ids);
        guid_ids.extend_from_slice(&out.guid_ids);
        for (&sid, &cnt) in out.spatial_contain_ids.iter().zip(&out.spatial_contain_counts) {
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
