// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::UnboundedStreamScanner;
use crate::api::unbounded_mesh_pack::{encode_oct_normal, zup_world_to_yup_tile_rows};

const SAMPLE_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_NAME('test''DATA; #999=IFCWALL();', '2026', ('a'), ('b'), '', '', '');
/* comment with DATA; #888=IFCSLAB(); */
ENDSEC;
DATA;
#10=IFCPROJECT('0123456789abcdefghijkl',$,'Proj',$,$,$,$,$,#11);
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
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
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
        for (&k, &v) in out.prop_keys.iter().zip(&out.prop_vals) { prop_edges.push((k, v)); }
        for (&k, &v) in out.void_keys.iter().zip(&out.void_vals) { void_edges.push((k, v)); }
        for (&k, &v) in out.style_keys.iter().zip(&out.style_vals) { style_edges.push((k, v)); }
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
    for i in 0..tail.block_min_ids.len() {
        let s = u64::from(tail.block_start_lo[i]) | (u64::from(tail.block_start_hi[i]) << 32);
        blocks.push((tail.block_min_ids[i], tail.block_max_ids[i], s, tail.block_lens[i]));
    }

    // 22 DATA records (header #999, comment #888, string #777, comment #666 MUST NOT be counted).
    assert_eq!(total_entities, 22);
    assert_eq!(oversized, 1, "must explicitly count >u32::MAX id #9999999999");
    assert_eq!(prop_edges, vec![(30, 32), (31, 32)]);
    assert_eq!(void_edges, vec![(31, 35)]);
    assert_eq!(style_edges, vec![(22, 36)]);
    assert!(guid_ids.contains(&10) && guid_ids.contains(&30) && guid_ids.contains(&31));
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0].0, 10);
    assert_eq!(blocks[0].1, u32::MAX);
    assert!(blocks[0].2 > 55_000_000_000, "64-bit block start must preserve offsets > 50 GiB");
    assert_eq!(prod_ids, vec![30, 31]);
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
fn zup_to_yup_transform_conjugation_is_exact() {
    // Identity with translation (10, 20, 30) in Z-up => Y-up (10, 30, -20).
    let id_m = [
        1.0, 0.0, 0.0, 10.0,
        0.0, 1.0, 0.0, 20.0,
        0.0, 0.0, 1.0, 30.0,
        0.0, 0.0, 0.0, 1.0,
    ];
    let rows = zup_world_to_yup_tile_rows(&id_m, [0.0; 3], [1.0, 2.0, 3.0]);
    assert_eq!(rows, [1.0, 0.0, 0.0, 9.0, 0.0, 1.0, 0.0, 28.0, 0.0, 0.0, 1.0, -23.0]);

    // +90 deg rotation around Z: (1,0,0) -> (0,1,0) in Z-up => (1,0,0) -> (0,0,-1) in Y-up.
    let rot_z = [
        0.0, -1.0, 0.0, 0.0,
        1.0, 0.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ];
    let r = zup_world_to_yup_tile_rows(&rot_z, [0.0; 3], [0.0; 3]);
    let vx = r[0] * 1.0 + r[1] * 0.0 + r[2] * 0.0 + r[3];
    let vy = r[4] * 1.0 + r[5] * 0.0 + r[6] * 0.0 + r[7];
    let vz = r[8] * 1.0 + r[9] * 0.0 + r[10] * 0.0 + r[11];
    assert!((vx - 0.0).abs() < 1e-6 && (vy - 0.0).abs() < 1e-6 && (vz - (-1.0)).abs() < 1e-6);
    assert_ne!(encode_oct_normal(0.0, 1.0, 0.0), encode_oct_normal(0.0, -1.0, 0.0));
}
