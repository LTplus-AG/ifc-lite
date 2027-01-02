// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::wire::{
    COL_AGG_CHILDREN, COL_AGG_PARENTS, COL_BLOCK_LENS, COL_BLOCK_MAX_IDS, COL_BLOCK_MIN_IDS,
    COL_BLOCK_START_HI, COL_BLOCK_START_LO, COL_GUID_HASH_LO, COL_GUID_IDS, COL_MAT_KEYS,
    COL_PROD_IDS, COL_PROD_REP_MAP_IDS,
    COL_PROD_UNRESOLVED_PARENT, COL_PROP_KEYS, COL_PROP_VALS, COL_SHARED_PLACE_IDS,
    COL_SPATIAL_CONTAIN_COUNTS, COL_SPATIAL_CONTAIN_IDS, COL_SPATIAL_NODE_IDS, COL_STYLE_KEYS,
    COL_STYLE_VALS, COL_TYPE_KEYS, COL_VOID_KEYS, COL_VOID_VALS,
};
use super::{UnboundedStreamScanner, SPATIAL_BUILDING, SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_STOREY};

const COL_TYPE_VALS: usize = COL_TYPE_KEYS + 1;
const COL_MAT_VALS: usize = COL_MAT_KEYS + 1;

// #13165: association records and material definition representations are
// inverse dependencies. Neither is reachable by walking an element's fields.
#[test]
fn material_select_and_inverse_records_survive_arbitrary_splits() {
    let src = b"#31=IFCMATERIALDEFINITIONREPRESENTATION('a;#100',$,(#30),/*material*/#25);\
                #29=IFCSTYLEDITEM($,(#28),$);\
                #32=IFCRELASSOCIATESMATERIAL($,$,'#11',$,(#24,#4294967295),#40);\
                #40=IFCMATERIALLIST((#25));\
                #15=IFCSTYLEDITEM(#11,(#14),$);";
    for width in [1, 7, src.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut styles = Vec::new();
        let mut materials = Vec::new();
        for (i, chunk) in src.chunks(width).enumerate() {
            let offset = i * width;
            let out = scanner.process_chunk_internal(chunk, offset as u64, offset + chunk.len() == src.len());
            assert!(!out.truncated_eof);
            assert_eq!(out.truncated_record_count, 0);
            assert_eq!(out.col(COL_STYLE_KEYS).len(), out.col(COL_STYLE_VALS).len());
            assert_eq!(out.col(COL_MAT_KEYS).len(), out.col(COL_MAT_VALS).len());
            styles.extend(out.col(COL_STYLE_KEYS).iter().copied().zip(out.col(COL_STYLE_VALS).iter().copied()));
            materials.extend(out.col(COL_MAT_KEYS).iter().copied().zip(out.col(COL_MAT_VALS).iter().copied()));
        }
        assert_eq!(materials, [(24, 40), (u32::MAX, 40)]);
        assert_eq!(styles, [(25, 31), (24, 32), (u32::MAX, 32), (11, 15)]);
    }
}

#[test]
fn refused_material_endpoints_preserve_good_siblings_and_count_each_record_once() {
    let src = b"#31=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#30),#4294967296);\
                #32=IFCRELASSOCIATESMATERIAL($,$,$,$,(#0,#24,#4294967296),#25);\
                #33=IFCRELASSOCIATESMATERIAL($,$,$,$,(#24),#4294967296);";
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src, 0, true);
    assert_eq!(out.oversized_id_count, 0);
    assert_eq!(out.truncated_record_count, 3);
    assert_eq!(out.col(COL_STYLE_KEYS), &[24]);
    assert_eq!(out.col(COL_STYLE_VALS), &[32]);
    assert_eq!(out.col(COL_MAT_KEYS), &[24]);
    assert_eq!(out.col(COL_MAT_VALS), &[25]);
}

#[test]
fn material_inverse_budget_keeps_selects_and_reports_loss_once_per_record() {
    use super::core::MAX_REL_TARGETS;
    // Repetition stresses the streamed endpoint limit without a large IFC fixture.
    let src = format!(
        "#1=IFCSTYLEDITEM(#11,(#14),$);#2=IFCSTYLEDITEM(#12,(#14),$);\
         #32=IFCRELASSOCIATESMATERIAL($,$,$,$,({}#24),#25);\
         #31=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#30),#25);",
        "#7,".repeat(MAX_REL_TARGETS - 1)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_MAT_KEYS).len(), MAX_REL_TARGETS);
    assert_eq!(out.col(COL_MAT_KEYS).last(), Some(&24));
    assert_eq!(out.col(COL_MAT_VALS).last(), Some(&25));
    assert_eq!(out.col(COL_STYLE_KEYS).len(), MAX_REL_TARGETS);
    assert_eq!(out.col(COL_STYLE_VALS).last(), Some(&32));
    assert_eq!(out.truncated_record_count, 2);
}

// #13165: several relations can assign the same type. Fetch only the one
// relating this occurrence while retaining the separate type lookup.
#[test]
fn typed_occurrences_index_their_own_material_inheritance_records() {
    let src = b"#90=IFCRELDEFINESBYTYPE($,$,$,$,(#24,#27),#40);\
                #60=IFCRELDEFINESBYTYPE($,$,$,$,(#26),#40);\
                #32=IFCRELASSOCIATESMATERIAL($,$,$,$,(#40),#25);";
    for width in [1, 7, src.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut types = Vec::new();
        let mut styles = Vec::new();
        for (i, chunk) in src.chunks(width).enumerate() {
            let offset = i * width;
            let out = scanner.process_chunk_internal(chunk, offset as u64, offset + chunk.len() == src.len());
            assert_eq!(out.truncated_record_count, 0);
            types.extend(out.col(COL_TYPE_KEYS).iter().copied().zip(out.col(COL_TYPE_VALS).iter().copied()));
            styles.extend(out.col(COL_STYLE_KEYS).iter().copied().zip(out.col(COL_STYLE_VALS).iter().copied()));
        }
        assert_eq!(types, [(24, 40), (27, 40), (26, 40)]);
        assert_eq!(styles, [(24, 90), (27, 90), (26, 60), (40, 32)]);
    }
}

// Placement-only cases need a real representation to isolate placement loss.
const DIRECT_SHAPE: &str = "#97=IFCFACETEDBREP(#96);\
    #98=IFCSHAPEREPRESENTATION($,'Body','Brep',(#97));\
    #99=IFCPRODUCTDEFINITIONSHAPE($,$,(#98));";

// #13169 r4898511920: both endpoints may be outside the fragment. Refusal
// is different from an absent optional item or a non-indexed attribute.
#[test]
fn refused_void_and_style_endpoints_count_the_record_once() {
    for (record, losses) in [
        ("IFCRELVOIDSELEMENT('0123456789abcdefghijkl',$,$,$,#2,#4294967296)", 1),
        ("IFCRELVOIDSELEMENT($,$,$,$,#4294967296,#3)", 1),
        ("IFCRELVOIDSELEMENT($,$,$,$,#4294967296,#0)", 1),
        ("IFCSTYLEDITEM(#4294967296,(#4),$)", 1),
        ("IFCINDEXEDCOLOURMAP(#0,$,#10,(1))", 1),
        ("IFCINDEXEDTEXTUREMAP((#11),#4294967296,#21)", 1),
        ("IFCINDEXEDTRIANGLETEXTUREMAP((#12),#4294967296,#22,((1,2,3)))", 1),
        ("IFCINDEXEDPOLYGONALTEXTUREMAP((#13),#4294967296,#23,(#33))", 1),
        ("IFCSTYLEDITEM($,(#4294967296),$)", 0),
    ] {
        let src = format!("#1={record};");
        for width in [1, 7, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut chunks = src.as_bytes().chunks(width).enumerate().peekable();
            while let Some((i, piece)) = chunks.next() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                let completed = chunks.peek().is_none();
                assert_eq!(out.truncated_record_count, if completed { losses } else { 0 }, "{record}");
                assert_eq!(out.oversized_id_count, 0);
                assert!(out.col(COL_VOID_KEYS).is_empty() && out.col(COL_VOID_VALS).is_empty());
                assert!(out.col(COL_STYLE_KEYS).is_empty() && out.col(COL_STYLE_VALS).is_empty());
            }
            let next = b"#6=IFCRELVOIDSELEMENT($,$,$,$,#0002,#4294967295);\
                         #7=IFCSTYLEDITEM(#3,(#4),$);#8=IFCINDEXEDTEXTUREMAP((#4294967296),#5,#21);";
            let out = scanner.process_chunk_internal(next, src.len() as u64, true);
            assert_eq!(out.truncated_record_count, 0);
            assert_eq!(out.col(COL_VOID_KEYS), &[2]);
            assert_eq!(out.col(COL_VOID_VALS), &[u32::MAX]);
            assert_eq!(out.col(COL_STYLE_KEYS), &[3, 5]);
            assert_eq!(out.col(COL_STYLE_VALS), &[7, 8]);
        }
    }
}

// #13169 r4898511920: the same record may already have lost a GlobalId or
// exceeded the body limit. Neither condition permits a second loss count.
#[test]
fn refused_small_edges_share_the_record_loss_count() {
    let src = format!(
        "#1=IFCRELVOIDSELEMENT('{}',$,$,$,#0,#4294967296);\
         #2=IFCSTYLEDITEM(#4294967296,({}#4),$);",
        "x".repeat(2049), "#3,".repeat(1500)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.entity_count, 2);
    assert_eq!(out.truncated_record_count, 2);
    assert!(out.col(COL_VOID_KEYS).is_empty() && out.col(COL_STYLE_KEYS).is_empty());
}

// #13169 r4898530928: an empty-looking prefix cannot turn Axis into a legacy body.
#[test]
fn clipped_axis_identifier_does_not_publish_a_map() {
    for (spaces, losses) in [(0, 0), (2044, 0), (2048, 1)] {
        let defs = format!(
            "#41=IFCMAPPEDITEM(#600,#2);#200=IFCPRODUCTDEFINITIONSHAPE($,$,(#101));\
             #101=IFCSHAPEREPRESENTATION($,'{}Axis','MappedRepresentation',(#41));",
            " ".repeat(spaces)
        );
        let mut scanner = UnboundedStreamScanner::new(true);
        let out = scanner.process_chunk_internal(defs.as_bytes(), 0, false);
        assert_eq!(out.truncated_record_count, losses);
        let wall = b"#300=IFCWALL($,$,$,$,$,$,#200,$);";
        let out = scanner.process_chunk_internal(wall, defs.len() as u64, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169 r4898530928: a clipped string outside the two label slots does
// not affect classification. Only the actual item reference selects a map.
#[test]
fn unrelated_clipped_string_preserves_a_complete_body_label() {
    let src = format!(
        "#41=IFCMAPPEDITEM(#600,#2);#200=IFCPRODUCTDEFINITIONSHAPE($,$,(#101));\
         #101=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',('{}',#41));\
         #300=IFCWALL($,$,$,$,$,$,#200,$);",
        "x".repeat(2049)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[600]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4898511961: a clipped label cannot let the first fallback win.
// Check the loss on the definition and again on the dependent product.
#[test]
fn clipped_representation_labels_do_not_publish_a_fallback_hint() {
    let space = r"\X2\0020\X0\";
    let exact_id = format!("{}    Body", space.repeat(170));
    let exact_ty = format!("{}MappedRepresentation", space.repeat(169));
    assert_eq!((exact_id.len(), exact_ty.len()), (2048, 2048));
    let over_id = format!("{}Body", space.repeat(171));
    let over_ty = format!(" {exact_ty}");
    let misleading = format!("{exact_id}-FallBack");
    let mapped = "MappedRepresentation";
    for (id, ty, clipped) in [
        (over_id.as_str(), mapped, true),
        (misleading.as_str(), mapped, true),
        ("Body", over_ty.as_str(), true),
        (over_id.as_str(), over_ty.as_str(), true),
        (exact_id.as_str(), exact_ty.as_str(), false),
        ("Body", mapped, false),
    ] {
        let definitions = format!(
            "#40=IFCMAPPEDITEM(#500,#2);#41=IFCMAPPEDITEM(#600,#2);\
             #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\
             #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#101));\
             #101=IFCSHAPEREPRESENTATION($,/* id */'{id}','{ty}',(#41));"
        );
        for width in [1, 19, definitions.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut chunks = definitions.as_bytes().chunks(width).enumerate().peekable();
            while let Some((i, piece)) = chunks.next() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                assert_eq!(out.truncated_record_count, u32::from(clipped && chunks.peek().is_none()));
            }
            let wall = b"#300=IFCWALL($,$,$,$,$,$,#200,$);";
            let out = scanner.process_chunk_internal(wall, definitions.len() as u64, true);
            assert_eq!(out.col(COL_PROD_IDS), &[300]);
            assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[if clipped { 0 } else { 600 }]);
            assert_eq!(out.truncated_record_count, 0);
        }
    }
}

// #13169 r4898511961: known attributes can constrain an incomplete tier.
// A stronger direct Body or a known earlier map still decides the result.
#[test]
fn clipped_labels_only_affect_products_they_could_displace() {
    let long = " ".repeat(2049);
    let src = format!(
        "#40=IFCMAPPEDITEM(#500,#2);#41=IFCMAPPEDITEM(#600,#2);#42=IFCFACETEDBREP(#3);\
         #100=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#40));\
         #101=IFCSHAPEREPRESENTATION($,'{long}Body','MappedRepresentation',(#41));\
         #102=IFCSHAPEREPRESENTATION($,'Body-FallBack','{long}Brep',(#42));\
         #103=IFCSHAPEREPRESENTATION($,'Body','Brep',(#42));\
         #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#101));\
         #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#103));\
         #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#102,#100));"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let defs = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    assert_eq!(defs.truncated_record_count, 2);
    let walls = b"#300=IFCWALL($,$,$,$,$,$,#200,$);#301=IFCWALL($,$,$,$,$,$,#201,$);\
                  #302=IFCWALL($,$,$,$,$,$,#202,$);";
    let out = scanner.process_chunk_internal(walls, src.len() as u64, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[500, 0, 500]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4898168036: a fragment need not contain the referenced definitions.
// Keep valid edges and charge the relationship once, on its semicolon.
#[test]
fn refused_streamed_endpoints_report_one_loss_and_keep_valid_edges() {
    for (targets, relating, keys, values, losses) in [
        ("#2,#4294967296", "#3", vec![2], vec![3], 1),
        ("#2,#0,#4294967296,#,#4", "#3", vec![2, 4], vec![3, 3], 1),
        ("#2", "#4294967296", vec![], vec![], 1),
        ("#2", "IFCPROPERTYSETDEFINITIONSET((#3,#4294967296,#5))", vec![2, 2], vec![3, 5], 1),
        ("#0002,#4294967295", "#3", vec![2, u32::MAX], vec![3, 3], 0),
    ] {
        // OwnerHistory and quoted text are not indexed relationship endpoints.
        let metadata = if losses == 0 { "#4294967296,'#4294967296'" } else { "$,$" };
        let src = format!(
            "#1=IFCRELDEFINESBYPROPERTIES('0123456789abcdefghijkl',{metadata},$,({targets}),{relating});"
        );
        for width in [1, 7, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut pieces = src.as_bytes().chunks(width).enumerate().peekable();
            while let Some((i, piece)) = pieces.next() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                assert_eq!(out.oversized_id_count, 0);
                if pieces.peek().is_some() {
                    assert!(out.col(COL_PROP_KEYS).is_empty());
                    assert_eq!(out.truncated_record_count, 0);
                } else {
                    assert_eq!(out.col(COL_PROP_KEYS), keys.as_slice());
                    assert_eq!(out.col(COL_PROP_VALS), values.as_slice());
                    assert_eq!(out.truncated_record_count, losses, "{src}");
                }
            }
            let tail = scanner.process_chunk_internal(&[], src.len() as u64, true);
            assert_eq!(tail.truncated_record_count, 0);
            assert!(!tail.truncated_eof);
        }
    }
}

// #13169 r4898168081: the first literal can exceed the raw cap even if
// its decoded GlobalId has 22 characters. Later strings are independent.
#[test]
fn clipped_wall_global_id_never_hashes_a_prefix_or_hides_the_product() {
    let guid = "0123456789abcdefghijkl";
    let hash = ifc_lite_core::hash::fnv1a64(guid.as_bytes());
    let page = r"\PA\";
    let exact = format!(r"{}\X4\0000003000000031\X0\23456789abcdefghijkl", page.repeat(501));
    let over = format!(r"{}\X2\0030\X0\123456789abcdefghijkl", page.repeat(504));
    assert_eq!((exact.len(), over.len()), (2048, 2049));
    for (id, clipped) in [
        (format!("{}{guid}", page.repeat(513)), true),
        (over, true),
        (format!("{exact}{page}"), true),
        (exact, false),
        (guid.to_owned(), false),
    ] {
        let src = format!(
            "#30=IFCWALL( /* lead */ '{id}',$,'Wall','{}',$,$,#99,$);", "x".repeat(2100)
        );
        for width in [1, 17, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            scanner.process_chunk_internal(DIRECT_SHAPE.as_bytes(), 0, false);
            let mut pieces = src.as_bytes().chunks(width).enumerate().peekable();
            while let Some((i, piece)) = pieces.next() {
                let offset = (DIRECT_SHAPE.len() + i * width) as u64;
                let out = scanner.process_chunk_internal(piece, offset, false);
                if pieces.peek().is_some() {
                    assert_eq!(out.truncated_record_count, 0);
                    assert!(out.col(COL_GUID_IDS).is_empty());
                    continue;
                }
                assert_eq!(out.col(COL_PROD_IDS), &[30]);
                assert_eq!(out.truncated_record_count, u32::from(clipped), "length {}", id.len());
                if clipped {
                    assert!(out.col(COL_GUID_IDS).is_empty());
                } else {
                    assert_eq!(out.col(COL_GUID_IDS), &[30]);
                    assert_eq!(out.col(COL_GUID_HASH_LO), &[hash as u32]);
                    assert_eq!(out.col(COL_GUID_HASH_LO + 1), &[(hash >> 32) as u32]);
                }
            }
            let next = b"#31=IFCWALL('1123456789abcdefghijkl',$,$,$,$,$,#99,$);";
            let out = scanner.process_chunk_internal(next, (DIRECT_SHAPE.len() + src.len()) as u64, true);
            assert_eq!(out.col(COL_GUID_IDS), &[31]);
            assert_eq!(out.truncated_record_count, 0);
        }
    }
}

// #13169 r4898168081: account for the record once even if another
// indexed field is lost. A later literal alone is not the GlobalId.
#[test]
fn clipped_global_id_and_other_losses_count_only_once() {
    let long = "x".repeat(2100);
    let src = format!(
        "#1=IFCWALL($,$,'{long}',$,$,$,$,$);\
         #2=IFCWALL('{long}',$,$,$,$,$,#999,$);\
         #3=IFCBUILDINGSTOREY('{long}',$,'{long}',$,$,$,$,$,.ELEMENT.,7.);\
         #4=IFCRELDEFINESBYPROPERTIES('{long}',$,$,$,(#2,#4294967296),#5);"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.entity_count, 4);
    assert_eq!(out.truncated_record_count, 3);
    assert_eq!(out.col(COL_PROD_IDS), &[2]);
    assert_eq!(out.col(COL_PROP_KEYS), &[2]);
    assert_eq!(out.col(COL_PROP_VALS), &[5]);
    assert_eq!(out.spatial_node_names, ["x".repeat(256)]);
    assert_eq!(out.spatial_node_elevations, [7.]);
    assert!(out.col(COL_GUID_IDS).is_empty());
}

// #13169 r4898530929: the entire first attribute must be a literal.
// A quote before anything but `,` or `)` closed no string, so such a record is
// refused and counted, as `ifc_lite_core` refuses it.
#[test]
fn global_id_requires_an_attribute_boundary() {
    let guid = "0123456789abcdefghijkl";
    for (suffix, valid) in [
        ("X", false), (" /* , */ X", false), ("/", false), (" /* ) */ 'second'", false),
        ("", true), (" \t/* X */\r\n", true),
    ] {
        let src = format!(
            "#1=IFCWALL('{guid}'{suffix},$,$,$,$,$,$,$);\
             #2=IFCRELDEFINESBYPROPERTIES('{guid}'{suffix},$,'later',$,(#4),#5);\
             #3=IFCWALL('{guid}');"
        );
        for width in [1, 7, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut ids = Vec::new();
            let mut edges = Vec::new();
            let mut truncated = 0;
            for (i, piece) in src.as_bytes().chunks(width).enumerate() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                ids.extend_from_slice(out.col(COL_GUID_IDS));
                edges.extend_from_slice(out.col(COL_PROP_KEYS));
                truncated += out.truncated_record_count;
            }
            assert_eq!(ids, if valid { vec![1, 2, 3] } else { vec![3] }, "{suffix:?} at {width}");
            assert_eq!(edges, if valid { vec![4] } else { vec![] }, "{suffix:?} at {width}");
            assert_eq!(truncated, if valid { 0 } else { 2 }, "{suffix:?} at {width}");
        }
    }
}

// #13169 r4897731768: the operand belongs to the literal, even if the
// directive spans three pushes or is immediately followed by its closing quote.
#[test]
fn page_apostrophe_does_not_end_the_record_or_hide_later_fields() {
    for (name, expected) in [(r"A\S\',B;#7", "A§,B;#7"), (r"5\S\'", "5§"), ("O''Brien", "O'Brien")] {
        let src = format!(
            "#1=IFCBUILDINGSTOREY($,$,'{name}',$,$,$,$,$,.ELEMENT.,12.5);\
             #2=IFCRELDEFINESBYPROPERTIES('0123456789abcdefghijkl',$,'{name}',$,(#30),#32);"
        );
        for width in [1, 2, 3, 7, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut names = Vec::new();
            let mut edges = Vec::new();
            let mut entities = 0;
            for (i, piece) in src.as_bytes().chunks(width).enumerate() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                entities += out.entity_count;
                if !out.spatial_node_names.is_empty() {
                    assert_eq!(out.spatial_node_elevations, [12.5]);
                }
                edges.extend_from_slice(out.col(COL_PROP_KEYS));
                names.extend(out.spatial_node_names);
                assert_eq!(out.truncated_record_count, 0);
            }
            assert!(!scanner.process_chunk_internal(&[], 0, true).truncated_eof);
            assert_eq!(entities, 2);
            assert_eq!(names, [expected]);
            assert_eq!(edges, [30]);
        }
    }
}

// #13169 r4897731776: compare both hash words across spellings and record types.
#[test]
fn escaped_global_ids_hash_the_decoded_value() {
    let src = br"#1=IFCWALL('0123456789abcdefghijkl',$,$,$,$,$,$,$);
                 #2=IFCWALL('\X\30123456789abcdefghijkl',$,$,$,$,$,$,$);
                 #3=IFCRELDEFINESBYPROPERTIES('\X2\0030\X0\123456789abcdefghijkl',$,$,$,(#1),#10);
                 #4=IFCWALL('\X\20123456789abcdefghijkl',$,$,$,$,$,$,$);
                 #5=IFCWALL('\X\30123456789abcdefghijk',$,$,$,$,$,$,$);";
    for width in [1, 5, src.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut rows = Vec::new();
        for (i, piece) in src.chunks(width).enumerate() {
            let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
            for (j, &id) in out.col(COL_GUID_IDS).iter().enumerate() {
                rows.push((id, out.col(COL_GUID_HASH_LO)[j], out.col(COL_GUID_HASH_LO + 1)[j]));
            }
        }
        let hash = ifc_lite_core::hash::fnv1a64(b"0123456789abcdefghijkl");
        assert_eq!(rows, [1, 2, 3].map(|id| (id, hash as u32, (hash >> 32) as u32)));
    }
}

// #13169 r4897731776: a fully escaped GlobalId exceeds the old 128-byte
// prefix. A clipped spelling must not hash even a plausible decoded prefix.
#[test]
fn streamed_guid_capture_is_bounded_to_the_first_literal() {
    let guid = "0123456789abcdefghijkl";
    let units = guid.bytes().map(|b| format!("{b:08X}")).collect::<String>();
    let escaped = format!("\\X4\\{units}\\X0\\");
    assert_eq!(escaped.len(), 184);
    let exact = format!("{}{escaped}", r"\PA\".repeat(466));
    assert_eq!(exact.len(), 2048);
    let hash = ifc_lite_core::hash::fnv1a64(guid.as_bytes());
    for (spelling, clipped) in [(guid.to_owned(), false), (escaped, false), (exact.clone(), false),
                                (format!("{exact}A"), true)] {
        let src = format!(
            "#1=IFCRELDEFINESBYPROPERTIES(/*lead*/'{spelling}',$,'{}',$,(#30,#31),#32);",
            "x".repeat(2100)
        );
        for width in [1, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut pieces = src.as_bytes().chunks(width).enumerate().peekable();
            while let Some((i, piece)) = pieces.next() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                assert!(scanner.inner.rec_body.len() <= 2051);
                if pieces.peek().is_some() {
                    assert_eq!(out.truncated_record_count, 0);
                    continue;
                }
                assert_eq!(out.col(COL_PROP_KEYS), &[30, 31]);
                assert_eq!(out.col(COL_PROP_VALS), &[32, 32]);
                assert_eq!(out.truncated_record_count, u32::from(clipped));
                if clipped {
                    assert!(out.col(COL_GUID_IDS).is_empty());
                } else {
                    assert_eq!(out.col(COL_GUID_IDS), &[1]);
                    assert_eq!(out.col(COL_GUID_HASH_LO), &[hash as u32]);
                    assert_eq!(out.col(COL_GUID_HASH_LO + 1), &[(hash >> 32) as u32]);
                }
            }
        }
    }
}

// #13169 r4897731789: tier decisions use decoded RepresentationIdentifier
// and RepresentationType, including when the fallback comes first.
#[test]
fn escaped_representation_attributes_select_the_same_body() {
    for (identifier, ty) in [
        ("Body", "MappedRepresentation"),
        (r"B\X\6Fdy", "MappedRepresentation"),
        ("Body", r"MappedRepresentati\X\6Fn"),
        (r"B\X\6Fdy", r"MappedRepresentati\X\6Fn"),
    ] {
        let src = format!(
            "#40=IFCMAPPEDITEM(#500,#2);#41=IFCMAPPEDITEM(#600,#2);\
             #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\
             #101=IFCSHAPEREPRESENTATION($,'{identifier}','{ty}',(#41));\
             #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#101));#300=IFCWALL($,$,$,$,$,$,#200,$);"
        );
        for width in [1, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut maps = Vec::new();
            for (i, piece) in src.as_bytes().chunks(width).enumerate() {
                let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
                maps.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
                assert_eq!(out.truncated_record_count, 0);
            }
            assert_eq!(maps, [600], "{identifier} / {ty}");
        }
    }
}

// #13169 r4897731780: refused members make the list incomplete, independently
// of a later product that consumes it. Leading zeros do not imply overflow.
#[test]
fn refused_list_members_preserve_uncertainty_across_chunks() {
    for (shapes, items, loss) in [
        ("#4294967296,#30", "#52", 1),
        ("#30", "#0,#4294967296,#52", 1),
        ("#30", "#,#52", 1),
        ("#000000000030", "#000000000052", 0),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let defs = format!(
            "#52=IFCMAPPEDITEM(#500,#2);\
             #30=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',({items}));\
             #20=IFCPRODUCTDEFINITIONSHAPE($,$,({shapes}));"
        );
        let first = scanner.process_chunk_internal(defs.as_bytes(), 0, false);
        assert_eq!(first.truncated_record_count, loss, "{defs}");
        let wall = b"#1=IFCWALL($,$,$,$,$,$,#20,$);";
        let out = scanner.process_chunk_internal(wall, defs.len() as u64, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[if loss == 0 { 500 } else { 0 }]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169 r4897731784: an earlier unknown may win the same tier. A later
// unknown in that tier, or an earlier unknown in a weaker tier, cannot.
#[test]
fn map_uncertainty_respects_tier_and_document_order() {
    for (shapes, items, map, loss) in [
        ("#30", "#51,#52", 0, 1),
        ("#30", "#52,#51", 500, 0),
        ("#31,#30", "#52", 0, 1),
        ("#30,#31", "#52", 500, 0),
        ("#32,#30", "#52", 500, 0),
        ("#33,#30", "#52", 0, 1),
        ("#30,#33", "#52", 500, 0),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let ty = if shapes.contains("#33") { "SweptSolid" } else { "MappedRepresentation" };
        let src = format!(
            "#52=IFCMAPPEDITEM(#500,#2);\
             #30=IFCSHAPEREPRESENTATION($,'Body','{ty}',({items}));\
             #31=IFCSHAPEREPRESENTATION($,'Body','{ty}',(#51));\
             #32=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#51));\
             #20=IFCPRODUCTDEFINITIONSHAPE($,$,({shapes}));#1=IFCWALL($,$,$,$,$,$,#20,$);"
        );
        let out = scanner.process_chunk_internal(src.as_bytes(), 0, false);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[map], "{shapes} {items}");
        assert_eq!(out.truncated_record_count, 0);
        let later = b"#51=IFCMAPPEDITEM(#600,#2);#33=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#51));\
                      #3=IFCWALL($,$,$,$,$,$,#20,$);";
        let known = scanner.process_chunk_internal(later, src.len() as u64, true);
        assert_eq!(known.col(COL_PROD_IDS), &[3]);
        assert_eq!(known.col(COL_PROD_REP_MAP_IDS), &[if loss == 1 { 600 } else { 500 }]);
        assert_eq!(known.truncated_record_count, 0);
    }
}

// #13169 r4897731770: losing an incomplete replacement must not permanently
// bar a subsequent complete definition from the shared table.
#[test]
fn omitted_root_can_be_redefined_and_survive_local_eviction() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let mut first = format!(
        "{DIRECT_SHAPE}#1=IFCCARTESIANPOINT((1.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
         #10=IFCLOCALPLACEMENT($,#2);"
    );
    assert_eq!(scanner.process_chunk_internal(first.as_bytes(), 0, false).col(COL_SHARED_PLACE_IDS), &[10]);
    let mut offset = first.len() as u64;
    first.clear();
    first.push_str("#20=IFCAXIS2PLACEMENT3D(#1,#21,$);#10=IFCLOCALPLACEMENT($,#20);");
    for id in 100..100 + 32_768 {
        first.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));"));
    }
    let pending = scanner.process_chunk_internal(first.as_bytes(), offset, false);
    assert_eq!(pending.truncated_record_count, 0);
    offset += first.len() as u64;
    assert_eq!(scanner.process_chunk_internal(&[], offset, false).truncated_record_count, 1);
    assert_eq!(scanner.process_chunk_internal(&[], offset, false).truncated_record_count, 0);
    let mut replacement = String::from(
        "#3=IFCCARTESIANPOINT((7.,0.,0.));#4=IFCAXIS2PLACEMENT3D(#3,$,$);#10=IFCLOCALPLACEMENT($,#4);"
    );
    for id in 40_000..40_000 + 16_385 {
        replacement.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#10,#4);"));
    }
    let out = scanner.process_chunk_internal(replacement.as_bytes(), offset, false);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(out.truncated_record_count, 0);
    let wall = b"#31=IFCWALL($,$,$,$,$,#10,#99,$);";
    let after = scanner.process_chunk_internal(wall, offset + replacement.len() as u64, true);
    assert_eq!(scanner.scratch_slot_counts().1, 0);
    assert_eq!(after.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
    assert_eq!(after.prod_world_xyz, [7., 0., 0.]);
    assert_eq!(after.truncated_record_count, 0);
}

// #13169 r4897708230: the most recent definition wins in both directions.
#[test]
fn seed_supersedes_parsed_root_until_next_definition() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = format!(
        "{DIRECT_SHAPE}#1=IFCCARTESIANPOINT((1.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
         #10=IFCLOCALPLACEMENT($,#2);#30=IFCWALL($,$,$,$,$,#10,#99,$);"
    );
    let parsed = scanner.process_chunk_internal(first.as_bytes(), 0, false);
    assert_eq!(parsed.prod_world_xyz, [1., 0., 0.]);
    assert_eq!(parsed.col(COL_SHARED_PLACE_IDS), &[10]);

    scanner.seed_shared_placements(&[10], &[0], &[1., 0., 0., 10., 0., 1., 0., 0., 0., 0., 1., 0.]);
    let second = b"#31=IFCWALL($,$,$,$,$,#10,#99,$);";
    let seeded = scanner.process_chunk_internal(second, first.len() as u64, false);
    assert_eq!(seeded.prod_world_xyz, [10., 0., 0.]);
    assert_eq!(seeded.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
    assert!(seeded.col(COL_SHARED_PLACE_IDS).is_empty());
    assert_eq!(seeded.truncated_record_count, 0);

    let third = b"#3=IFCCARTESIANPOINT((7.,0.,0.));#4=IFCAXIS2PLACEMENT3D(#3,$,$);\
                  #10=IFCLOCALPLACEMENT($,#4);#32=IFCWALL($,$,$,$,$,#10,#99,$);";
    let updated = scanner.process_chunk_internal(third, (first.len() + second.len()) as u64, true);
    assert_eq!(updated.prod_world_xyz, [7., 0., 0.]);
    assert_eq!(updated.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(updated.shared_place_mats[3], 7.);
    assert_eq!(scanner.scratch_slot_counts().1, 1);
}

// #13169 r4897731786: eviction cannot change the visible seeded transform.
#[test]
fn seeded_transform_is_stable_across_local_eviction() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = format!(
        "{DIRECT_SHAPE}#1=IFCCARTESIANPOINT((1.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
         #10=IFCLOCALPLACEMENT($,#2);"
    );
    scanner.process_chunk_internal(first.as_bytes(), 0, false);
    scanner.seed_shared_placements(&[10], &[0], &[1., 0., 0., 10., 0., 1., 0., 0., 0., 0., 1., 0.]);
    let second = b"#31=IFCWALL($,$,$,$,$,#10,#99,$);";
    let before = scanner.process_chunk_internal(second, first.len() as u64, false);
    assert_eq!(before.prod_world_xyz, [10., 0., 0.]);
    let mut offset = (first.len() + second.len()) as u64;
    let mut children = String::new();
    for id in 100..100 + 16_385 {
        children.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#10,#2);"));
    }
    assert_eq!(scanner.process_chunk_internal(children.as_bytes(), offset, false).truncated_record_count, 0);
    offset += children.len() as u64;
    let wall = b"#33=IFCWALL($,$,$,$,$,#10,#99,$);";
    let after = scanner.process_chunk_internal(wall, offset, false);
    assert_eq!(scanner.scratch_slot_counts().1, 0);
    assert_eq!(after.prod_world_xyz, [10., 0., 0.]);
    assert_eq!(after.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
    assert_eq!(after.truncated_record_count, 0);
}

// #13169 r4897708230: a seeded root no longer contributes to its old
// parent's two-child promotion threshold.
#[test]
fn seeding_a_parsed_child_detaches_it_from_its_old_parent() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = b"#1=IFCCARTESIANPOINT((1.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
                  #10=IFCLOCALPLACEMENT(#9,#2);#11=IFCLOCALPLACEMENT(#10,#2);";
    let parsed = scanner.process_chunk_internal(first, 0, false);
    assert!(parsed.col(COL_SHARED_PLACE_IDS).is_empty());
    scanner.seed_shared_placements(&[11], &[0], &[1., 0., 0., 10., 0., 1., 0., 0., 0., 0., 1., 0.]);
    let next = b"#12=IFCLOCALPLACEMENT(#10,#2);";
    let one = scanner.process_chunk_internal(next, first.len() as u64, false);
    assert!(one.col(COL_SHARED_PLACE_IDS).is_empty());
    let last = b"#13=IFCLOCALPLACEMENT(#10,#2);";
    let two = scanner.process_chunk_internal(last, (first.len() + next.len()) as u64, true);
    assert_eq!(two.col(COL_SHARED_PLACE_IDS), &[10]);
}

// #13169 r4897708319: both walls count as entities, but only a geometry
// job with a valid Representation reference has a product row.
#[test]
fn product_rows_require_a_representation_reference() {
    let mut scanner = UnboundedStreamScanner::new(true);
    scanner.process_chunk_internal(DIRECT_SHAPE.as_bytes(), 0, false);
    let walls = b"#30=IFCWALL('0123456789abcdefghijkl',$,$,$,$,$,$,$,$);\
                  #31=IFCWALL('1123456789abcdefghijkl',$,$,$,$,$,#99,$,$);";
    let out = scanner.process_chunk_internal(walls, DIRECT_SHAPE.len() as u64, true);
    assert_eq!(out.entity_count, 2);
    assert_eq!(out.col(COL_GUID_IDS), &[30, 31]);
    assert_eq!(out.col(COL_PROD_IDS), &[31]);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4898758930: a refused Representation loses the product row,
// but the entity and its GlobalId are still indexed at the semicolon.
#[test]
fn refused_product_representation_reports_one_loss_without_a_row() {
    let walls = b"#30=IFCWALL('0123456789abcdefghijkl',$,$,$,$,$,#4294967296,$);\
                  #31=IFCWALL('1123456789abcdefghijkl',$,$,$,$,$,#0,$);\
                  #32=IFCWALL('2123456789abcdefghijkl',$,$,$,$,$,#99X,$);";
    for width in [1, walls.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut ids = Vec::new();
        for (i, piece) in walls.chunks(width).enumerate() {
            let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
            let completed = piece.iter().filter(|&&b| b == b';').count() as u32;
            assert_eq!(out.entity_count, completed);
            assert!(out.col(COL_PROD_IDS).is_empty());
            assert_eq!(out.oversized_id_count, 0);
            assert_eq!(out.truncated_record_count, completed);
            ids.extend_from_slice(out.col(COL_GUID_IDS));
        }
        assert_eq!(ids, [30, 31, 32]);
        let end = scanner.process_chunk_internal(&[], walls.len() as u64, true);
        assert_eq!(end.truncated_record_count, 0);
        assert!(!end.truncated_eof);
    }
}

// #13169 r4898758930: splitting a valid reference after '#' must not
// charge the absent representation before it or lose the represented row.
#[test]
fn split_valid_and_absent_product_representations_are_lossless() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let prefix = format!("{DIRECT_SHAPE}#30=IFCWALL($,$,$,$,$,$,$,$);#31=IFCWALL($,$,$,$,$,$,#");
    let first = scanner.process_chunk_internal(prefix.as_bytes(), 0, false);
    assert!(first.col(COL_PROD_IDS).is_empty());
    assert_eq!(first.truncated_record_count, 0);
    assert_eq!(first.oversized_id_count, 0);
    let out = scanner.process_chunk_internal(b"99,$);", prefix.len() as u64, true);
    assert_eq!(out.col(COL_PROD_IDS), &[31]);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
    assert_eq!(out.truncated_record_count, 0);
    assert_eq!(out.oversized_id_count, 0);
}

// #13169 r4900432141: without a product row the spatial record is the
// only place to report a refused ObjectPlacement. Split inside the token.
#[test]
fn refused_site_placement_without_representation_keeps_the_node() {
    for (left, right) in [("$", "X"), ("#429496729", "6")] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let prefix = format!("#31=IFCSITE($,$,'Site',$,$,{left}");
        let suffix = format!("{right},$,$,.ELEMENT.,$,$,$,$,$);");
        let first = scanner.process_chunk_internal(prefix.as_bytes(), 0, false);
        assert!(first.col(COL_SPATIAL_NODE_IDS).is_empty());
        assert_eq!(first.truncated_record_count, 0);
        let out = scanner.process_chunk_internal(suffix.as_bytes(), prefix.len() as u64, true);
        assert_eq!(out.entity_count, 1);
        assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[31]);
        assert_eq!(out.spatial_node_names, ["Site"]);
        assert!(out.col(COL_PROD_IDS).is_empty());
        assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
        assert_eq!(out.oversized_id_count, 0);
        assert_eq!(out.truncated_record_count, 1, "{left}{right}");
    }
}

// #13169 r4900432141: keep the product's unresolved marker even when
// the spatial node already reports the refused placement.
#[test]
fn represented_spatial_placement_refusal_preserves_product_marker() {
    let prefix = format!("{DIRECT_SHAPE}#31=IFCBUILDINGSTOREY($,$,'Level',$,$,#429496729");
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(prefix.as_bytes(), 0, false);
    assert_eq!(first.truncated_record_count, 0);
    let suffix = b"6,#99,$,.ELEMENT.,2.);#32=IFCSITE($,$,'Site',$,$,$,#99,$,.ELEMENT.,$,$,$,$,$);";
    let out = scanner.process_chunk_internal(suffix, prefix.len() as u64, true);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[31, 32]);
    assert_eq!(out.col(COL_PROD_IDS), &[31, 32]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[31, 32]);
    assert_eq!(out.truncated_record_count, 1);
}

// #13169 r4900432141: prior name loss, refused Representation and deferred
// map uncertainty must each share the site's placement refusal charge.
#[test]
fn refused_spatial_placement_shares_the_record_loss() {
    for (name, rep) in [("N".repeat(257), "$"), ("Site".into(), "$X"), ("Site".into(), "#999")] {
        let src = format!("#31=IFCSITE($,$,'{name}',$,$,$X,{rep},$,.ELEMENT.,$,$,$,$,$);");
        let mut scanner = UnboundedStreamScanner::new(true);
        let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
        assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[31]);
        assert_eq!(out.spatial_node_names[0].len(), name.len().min(256));
        if rep == "#999" {
            assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[31]);
        } else {
            assert!(out.col(COL_PROD_IDS).is_empty());
        }
        assert_eq!(out.truncated_record_count, 1, "{rep}");
    }
}

// #13169 r4900432141: a project has LongName in slot 5. An absent site
// placement does nothing, while a valid one promotes a non-root pair.
#[test]
fn spatial_placement_defaults_and_valid_promotion_stay_lossless() {
    let src = b"#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
        #10=IFCLOCALPLACEMENT(#9,#2);#30=IFCPROJECT($,$,$,$,$,'Campus',$,$,$);\
        #31=IFCSITE($,$,'Absent',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\
        #32=IFCSITE($,$,'Valid',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);";
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src, 0, true);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[30, 31, 32]);
    assert_eq!(out.spatial_node_names, ["Campus", "Absent", "Valid"]);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10]);
    assert!(out.col(COL_PROD_IDS).is_empty());
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899171371: a leading $ alone cannot decide whether a storey's
// Representation is absent. The following chunk may complete a refused token.
#[test]
fn malformed_spatial_representation_preserves_the_node_and_reports_loss() {
    let prefix = b"#31=IFCBUILDINGSTOREY($,$,'Level',$,$,$,$";
    let suffix = b"X,$,.ELEMENT.,2.);";
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(prefix, 0, false);
    assert_eq!(first.entity_count, 0);
    assert_eq!(first.truncated_record_count, 0);
    assert!(first.col(COL_SPATIAL_NODE_IDS).is_empty());
    let out = scanner.process_chunk_internal(suffix, prefix.len() as u64, true);
    assert_eq!(out.entity_count, 1);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[31]);
    assert_eq!(out.spatial_node_names, ["Level"]);
    assert_eq!(out.spatial_node_elevations, [2.]);
    assert!(out.col(COL_PROD_IDS).is_empty());
    assert_eq!(out.oversized_id_count, 0);
    assert_eq!(out.truncated_record_count, 1);
}

// #13169 r4899171371: only an eligible product can have a Representation.
// A clipped spatial name and refused reference share one record loss.
#[test]
fn spatial_representation_controls_preserve_rows_and_prior_losses() {
    let src = format!(
        "{DIRECT_SHAPE}#30=IFCBUILDINGSTOREY($,$,'Absent',$,$,$,$,$,.ELEMENT.,1.);\
         #31=IFCBUILDINGSTOREY($,$,'Valid',$,$,$,#99,$,.ELEMENT.,2.);\
         #32=IFCBUILDINGSTOREY($,$,'{}',$,$,$,$X,$,.ELEMENT.,3.);\
         #33=IFCOWNERHISTORY(#1,#2,$,.ADDED.,$,$,#99,0);\
         #34=IFCOWNERHISTORY(#1,#2,$,.ADDED.,$,$,$X,0);",
        "N".repeat(257)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[30, 31, 32]);
    assert_eq!(out.spatial_node_names[2], "N".repeat(256));
    assert_eq!(out.col(COL_PROD_IDS), &[31]);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
    assert_eq!(out.oversized_id_count, 0);
    assert_eq!(out.truncated_record_count, 1);
}

// #13169 r4898758930: clipping or spatial metadata can already have
// charged this record before the Representation slot is examined.
#[test]
fn refused_product_representation_shares_prior_record_losses() {
    let src = format!(
        "#30=IFCWALL('{}',$,$,$,$,$,#4294967296,$);\
         #31=IFCBUILDINGSTOREY($,$,'{}',$,$,$,#4294967296,$,.ELEMENT.,2.);\
         #32=IFCWALL($,$,$,$,$,$,#4294967296,$){};",
        "G".repeat(2049), "N".repeat(257), " ".repeat(17_000)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.entity_count, 3);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[31]);
    assert_eq!(out.spatial_node_names, ["N".repeat(256)]);
    assert!(out.col(COL_PROD_IDS).is_empty());
    assert_eq!(out.oversized_id_count, 0);
    assert_eq!(out.truncated_record_count, 3);
}

// #13169: malformed headers cannot inherit IfcRoot membership across records.
#[test]
fn malformed_header_does_not_inherit_guid_eligibility() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = b"#6=IFCWALL('0123456789abcdefghijkl',$,$,$,$,$,$,$);";
    assert_eq!(scanner.process_chunk_internal(first, 0, false).col(COL_GUID_IDS), &[6]);
    let next = b"#7=IFCFOO[('1123456789abcdefghijkl')];#8=IFCWALL('2123456789abcdefghijkl',$,$,$,$,$,$,$);";
    let out = scanner.process_chunk_internal(next, first.len() as u64, true);
    assert_eq!(out.col(COL_GUID_IDS), &[8]);
}

// #13169: comments can separate tokens but cannot splice type names. A
// malformed header must consume quoted semicolons without emitting metadata.
#[test]
fn separated_or_malformed_headers_do_not_publish_metadata() {
    for bad in ["IFC/*c*/WALL", "IFC WALL", "IFCWALL[", "IFC'junk'WALL"] {
        for width in [1, 7, 512] {
            let text = format!(
                "#1={bad}('0123456789abcdefghijkl',$,'bad;',$,$,$,#27,$)];\
                 #2/*c*/=/*c*/IFCWALL/*c*/('1123456789abcdefghijkl',$,$,$,$,$,#27,$);"
            );
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut guids = Vec::new();
            let mut products = Vec::new();
            for (i, part) in text.as_bytes().chunks(width).enumerate() {
                let out = scanner.process_chunk_internal(part, (i * width) as u64, false);
                guids.extend_from_slice(out.col(COL_GUID_IDS));
                products.extend_from_slice(out.col(COL_PROD_IDS));
            }
            assert_eq!(guids, [2], "{bad}");
            assert_eq!(products, [2], "{bad}");
            assert!(!scanner.process_chunk_internal(&[], 0, true).truncated_eof);
        }
    }
}

// #13169: empty tokens are invalid, even though $ and * allow a default.
#[test]
fn empty_placement_tokens_do_not_supply_defaults() {
    let text = format!(
        "{DIRECT_SHAPE}#1=IFCCARTESIANPOINT((1.,2.,3.));\
         #2=IFCAXIS2PLACEMENT3D(#1,,$);#3=IFCLOCALPLACEMENT($,#2);\
         #4=IFCAXIS2PLACEMENT3D(#1,$,*);#5=IFCLOCALPLACEMENT(*,#4);\
         #6=IFCLOCALPLACEMENT(,#4);\
         #7=IFCWALL($,$,$,$,$,#3,#99,$);#8=IFCWALL($,$,$,$,$,#5,#99,$);\
         #9=IFCWALL($,$,$,$,$,#6,#99,$);#10=IFCWALL($,$,$,$,$,,#99,$);"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(text.as_bytes(), 0, true);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[5]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[3, 0, 6, 10]);
    assert_eq!(out.prod_world_xyz[3..6], [1., 2., 3.]);
}

// #13169: a UTF-8 sequence may straddle the raw 2,048-byte capture limit
// even if its decoded prefix uses far less than 256 bytes.
#[test]
fn raw_name_capture_drops_only_incomplete_utf8() {
    for (suffix, expected) in [("abcé", "abc"), ("abé", "abé"), ("abéZ", "abé")] {
        let name = format!("{}{suffix}", "\\PA\\".repeat(511));
        let text = format!("#5=IFCBUILDINGSTOREY($,$,'{name}',$,$,$,$,$,.ELEMENT.,1.);");
        let mut scanner = UnboundedStreamScanner::new(true);
        let out = scanner.process_chunk_internal(text.as_bytes(), 0, true);
        assert_eq!(out.spatial_node_names, [expected]);
        assert_eq!(out.truncated_record_count, u32::from(name.len() > 2048));
    }
}

// #13169: a replacement must invalidate the old matrix before a retry,
// including the interval when the new placement cannot yet resolve.
#[test]
fn redefined_root_never_falls_back_to_the_old_shared_transform() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = b"#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#10=IFCLOCALPLACEMENT($,#2);";
    let old = scanner.process_chunk_internal(first, 0, false);
    assert_eq!(old.col(COL_SHARED_PLACE_IDS), &[10]);
    let second = format!("{DIRECT_SHAPE}#10=IFCLOCALPLACEMENT($,#4);#30=IFCWALL($,$,$,$,$,#10,#99,$);");
    let mut offset = first.len() as u64;
    let waiting = scanner.process_chunk_internal(second.as_bytes(), offset, false);
    assert_eq!(waiting.col(COL_PROD_UNRESOLVED_PARENT), &[10]);
    offset += second.len() as u64;
    let mut third = String::from("#3=IFCCARTESIANPOINT((7.,8.,9.));#4=IFCAXIS2PLACEMENT3D(#3,$,$);");
    for id in 1000..1000 + 32_769 {
        third.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));"));
    }
    let replacement = scanner.process_chunk_internal(third.as_bytes(), offset, false);
    assert_eq!(replacement.col(COL_SHARED_PLACE_IDS), &[10]);
    offset += third.len() as u64;
    let wall = b"#31=IFCWALL($,$,$,$,$,#10,#99,$);";
    let out = scanner.process_chunk_internal(wall, offset, true);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
    assert_eq!(out.prod_world_xyz, [7., 8., 9.]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4898530933: a span can exist but have an invalid coordinate count.
// Only the replacement of the refused point or direction should retry this root.
#[test]
fn refused_coordinate_replacement_wakes_its_pending_root() {
    for (axis, refused, replacement) in [
        ("#21,$,$", "IFCCARTESIANPOINT((1.,2.,3.,4.))", "IFCCARTESIANPOINT((7.,8.,9.))"),
        ("#22,#21,$", "IFCDIRECTION((0.,0.,1.,4.))", "IFCDIRECTION((0.,0.,1.))"),
        ("#22,$,#21", "IFCDIRECTION((1.,0.,0.,4.))", "IFCDIRECTION((1.,0.,0.))"),
    ] {
        let src = format!(
            "#10=IFCLOCALPLACEMENT($,#20);#20=IFCAXIS2PLACEMENT3D({axis});\
             #21={refused};#22=IFCCARTESIANPOINT((7.,8.,9.));#11=IFCLOCALPLACEMENT($,#30);"
        );
        let mut scanner = UnboundedStreamScanner::new(true);
        let first = scanner.process_chunk_internal(src.as_bytes(), 0, false);
        assert!(first.col(COL_SHARED_PLACE_IDS).is_empty());
        let visits = scanner.inner.promotion_visits;
        let unrelated = b"#23=IFCCARTESIANPOINT((1.,2.,3.));";
        scanner.process_chunk_internal(unrelated, src.len() as u64, false);
        assert_eq!(scanner.inner.promotion_visits, visits);
        let fix = format!("#21={replacement};");
        let out = scanner.process_chunk_internal(fix.as_bytes(), (src.len() + unrelated.len()) as u64, true);
        assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10], "{axis}");
        assert_eq!([out.shared_place_mats[3], out.shared_place_mats[7], out.shared_place_mats[11]], [7., 8., 9.]);
        assert_eq!(out.truncated_record_count, 0);
        assert_eq!(scanner.inner.promotion_visits - visits, 1);
    }
}

// #13169: an axis replacement can change the missing point of a pending
// root. Retire the old retry without revisiting unrelated placements.
#[test]
fn pending_root_retries_on_axis_replacement() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let mut first = String::from("#10=IFCLOCALPLACEMENT($,#20);#20=IFCAXIS2PLACEMENT3D(#21,$,$);");
    for id in 1000..1100 {
        first.push_str(&format!("#{id}=IFCLOCALPLACEMENT($,#50);"));
    }
    scanner.process_chunk_internal(first.as_bytes(), 0, false);
    let initial = scanner.inner.promotion_visits;
    let next = b"#20=IFCAXIS2PLACEMENT3D(#22,$,$);#22=IFCCARTESIANPOINT((7.,8.,9.));";
    let out = scanner.process_chunk_internal(next, first.len() as u64, false);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(out.shared_place_mats[3], 7.);
    let old = b"#21=IFCCARTESIANPOINT((1.,2.,3.));";
    let tail = scanner.process_chunk_internal(old, (first.len() + next.len()) as u64, true);
    assert!(tail.col(COL_SHARED_PLACE_IDS).is_empty());
    assert_eq!(scanner.inner.promotion_visits - initial, 1);
}

// #13169: a promoted matrix depends on its axis and the axis's leaf
// definitions. Evicting local points must not resurrect a superseded matrix.
#[test]
fn settled_root_recomputes_only_for_replaced_inputs() {
    for (change, x, xx, zz) in [
        ("#20=IFCAXIS2PLACEMENT3D(#22,#23,#24);", 7., 1., 1.),
        ("#21=IFCCARTESIANPOINT((7.,0.,0.));", 7., 1., 1.),
        ("#24=IFCDIRECTION((0.,1.,0.));", 1., 0., 1.),
        ("#23=IFCDIRECTION((0.,0.,-1.));", 1., 1., -1.),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut first = format!(
            "{DIRECT_SHAPE}#10=IFCLOCALPLACEMENT($,#20);#20=IFCAXIS2PLACEMENT3D(#21,#23,#24);\
             #21=IFCCARTESIANPOINT((1.,0.,0.));#22=IFCCARTESIANPOINT((7.,0.,0.));\
             #23=IFCDIRECTION((0.,0.,1.));#24=IFCDIRECTION((1.,0.,0.));\
             #50=IFCAXIS2PLACEMENT3D(#22,$,$);"
        );
        for id in 1000..1100 {
            first.push_str(&format!("#{id}=IFCLOCALPLACEMENT($,#50);"));
        }
        let initial = scanner.process_chunk_internal(first.as_bytes(), 0, false);
        assert_eq!(initial.col(COL_SHARED_PLACE_IDS).len(), 101);
        let visits = scanner.inner.promotion_visits;
        let mut next = String::from(change);
        for id in 2000..2000 + 32_769 {
            next.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));"));
        }
        let updated = scanner.process_chunk_internal(next.as_bytes(), first.len() as u64, false);
        assert_eq!(updated.col(COL_SHARED_PLACE_IDS), &[10]);
        assert_eq!(updated.shared_place_mats[0], xx);
        assert_eq!(updated.shared_place_mats[3], x);
        assert_eq!(updated.shared_place_mats[10], zz);
        assert_eq!(scanner.inner.promotion_visits - visits, 1);
        let wall = b"#30=IFCWALL($,$,$,$,$,#10,#99,$);";
        let out = scanner.process_chunk_internal(wall, (first.len() + next.len()) as u64, true);
        assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
        assert_eq!(out.prod_world_xyz, [x as f32, 0., 0.]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #14048: a promoted root's point slab is evicted (chunk 2 overfills it, so
// chunk 3 starts by dropping it). Redefining another input in chunk 3 makes
// the published matrix stale, and the rebuild needs the evicted point, which
// will never return. That loss used to be silent: no matrix replaced the
// superseded one and truncatedRecordCount stayed 0. Redefining the evicted
// point itself is the control: it supplies the input and the rebuild lands.
// A lost rebuild stays queued, so the same point arriving later recovers it.
#[test]
fn invalidated_root_reports_loss_when_an_evicted_input_cannot_return() {
    let first = "#10=IFCLOCALPLACEMENT($,#20);#20=IFCAXIS2PLACEMENT3D(#21,#23,#24);\
        #21=IFCCARTESIANPOINT((1.,0.,0.));#23=IFCDIRECTION((0.,0.,1.));#24=IFCDIRECTION((1.,0.,0.));";
    let mut flood = String::new();
    for id in 2000..2000 + 32_769 {
        flood.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));"));
    }
    for (change, lost) in [
        ("#24=IFCDIRECTION((0.,1.,0.));", true),
        ("#20=IFCAXIS2PLACEMENT3D(#21,#23,#24);", true),
        ("#21=IFCCARTESIANPOINT((7.,0.,0.));", false),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let promoted = scanner.process_chunk_internal(first.as_bytes(), 0, false);
        assert_eq!(promoted.col(COL_SHARED_PLACE_IDS), &[10]);
        let filler = scanner.process_chunk_internal(flood.as_bytes(), first.len() as u64, false);
        assert_eq!(filler.truncated_record_count, 0);
        let third = format!("{change}{DIRECT_SHAPE}#30=IFCWALL($,$,$,$,$,#10,#99,$);");
        let offset = (first.len() + flood.len()) as u64;
        let out = scanner.process_chunk_internal(third.as_bytes(), offset, !lost);
        if lost {
            assert_eq!(out.truncated_record_count, 1, "{change}");
            assert!(out.col(COL_SHARED_PLACE_IDS).is_empty(), "{change}");
            assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[10], "{change}");
            let fourth = b"#21=IFCCARTESIANPOINT((7.,0.,0.));#31=IFCWALL($,$,$,$,$,#10,#99,$);";
            let recovered = scanner.process_chunk_internal(fourth, offset + third.len() as u64, true);
            assert_eq!(recovered.truncated_record_count, 0, "{change}: no second charge");
            assert_eq!(recovered.col(COL_SHARED_PLACE_IDS), &[10], "{change}");
            assert_eq!(recovered.col(COL_PROD_UNRESOLVED_PARENT), &[0], "{change}");
            assert_eq!(recovered.prod_world_xyz[0], 7., "{change}");
        } else {
            assert_eq!(out.truncated_record_count, 0, "{change}");
            assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10], "{change}");
            assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[0], "{change}");
            assert_eq!(out.prod_world_xyz, [7., 0., 0.], "{change}");
        }
    }
}

// #13169: count actual work, independent of CI hardware and timing.
#[test]
fn one_root_per_push_only_visits_new_placements() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let axis = b"#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);";
    scanner.process_chunk_internal(axis, 0, false);
    let mut offset = axis.len() as u64;
    let count = 16_384;
    for id in 10..10 + count {
        let root = format!("#{id}=IFCLOCALPLACEMENT($,#2);");
        let out = scanner.process_chunk_internal(root.as_bytes(), offset, false);
        assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[id]);
        assert_eq!(out.truncated_record_count, 0);
        offset += root.len() as u64;
    }
    let visits = scanner.inner.promotion_visits;
    eprintln!("{count} independent roots, {visits} placement updates and promotion visits");
    assert!((count as usize..=2 * count as usize).contains(&visits), "{visits} promotion visits");
}

// #13169: pending roots must leave space for new children, even after compaction.
#[test]
fn full_pending_table_does_not_rebuild_for_each_child() {
    for force_eviction in [false, true] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut first = String::new();
        let roots = 10u32..10 + 16_384;
        for id in roots.clone() {
            first.push_str(&format!("#{id}=IFCLOCALPLACEMENT($,#2);"));
        }
        if force_eviction {
            for id in 30_000..30_000 + 16_385 {
                first.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#10,#2);"));
            }
        }
        let pending = scanner.process_chunk_internal(first.as_bytes(), 0, false);
        assert!(pending.col(COL_SHARED_PLACE_IDS).is_empty());
        assert_eq!(pending.truncated_record_count, 0);
        let mut offset = first.len() as u64;
        // Trigger any eviction due to the first chunk before measuring new work.
        let boundary = scanner.process_chunk_internal(b"", offset, false);
        assert_eq!(boundary.truncated_record_count, 0);
        assert_eq!(scanner.scratch_slot_counts().1, 16_384);
        let initial = scanner.inner.promotion_visits;
        for id in 20_000..20_032 {
            let child = format!("#{id}=IFCLOCALPLACEMENT(#10,#2);");
            let out = scanner.process_chunk_internal(child.as_bytes(), offset, false);
            assert_eq!(out.truncated_record_count, 0);
            assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
            offset += child.len() as u64;
        }
        let visits = scanner.inner.promotion_visits - initial;
        assert!(visits <= 64, "{visits} placement visits for 32 children");
        let axis = b"#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);";
        let ready = scanner.process_chunk_internal(axis, offset, false);
        assert_eq!(ready.col(COL_SHARED_PLACE_IDS), roots.collect::<Vec<_>>());
        assert_eq!(ready.truncated_record_count, 0);
        // Resolving the roots must not immediately discard the most recent child.
        let wall = format!("{DIRECT_SHAPE}#50000=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#20031,#99,$);");
        let out = scanner.process_chunk_internal(wall.as_bytes(), offset + axis.len() as u64, true);
        assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
        assert_eq!(out.prod_world_xyz, [2., 4., 6.]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169: unrelated records must not requeue pending roots.
#[test]
fn pending_roots_only_retry_on_their_own_dependency() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let mut roots = String::new();
    for id in 100..1100 {
        roots.push_str(&format!("#{id}=IFCLOCALPLACEMENT($,#20);"));
    }
    scanner.process_chunk_internal(roots.as_bytes(), 0, false);
    let mut offset = roots.len() as u64;
    let initial = scanner.inner.promotion_visits;
    for id in 1200..1300 {
        let point = format!("#{id}=IFCCARTESIANPOINT((1.,2.,3.));");
        scanner.process_chunk_internal(point.as_bytes(), offset, false);
        offset += point.len() as u64;
    }
    assert_eq!(scanner.inner.promotion_visits, initial);
    // Seeding supersedes a pending definition and must release its retry entry.
    scanner.seed_shared_placements(&[100], &[0], &[1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0.]);
    assert_eq!(scanner.inner.m(super::wire::M_PENDING_PLACE).len(), 999);
    let axis = b"#20=IFCAXIS2PLACEMENT3D(#21,$,$);";
    scanner.process_chunk_internal(axis, offset, false);
    let out = scanner.process_chunk_internal(b"#21=IFCCARTESIANPOINT((1.,2.,3.));", offset + axis.len() as u64, true);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), (101..1100).collect::<Vec<_>>());
    assert_eq!(out.truncated_record_count, 0);
    assert!(scanner.inner.m(super::wire::M_PENDING_PLACE).is_empty());
}

// #13169: count distinct children through replacements.
#[test]
fn parent_promotion_tracks_distinct_children_and_forward_retries() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let mut offset = 0;
    for (text, expected) in [
        ("#1=IFCLOCALPLACEMENT(#9,#20);", &[][..]),
        ("#2=IFCLOCALPLACEMENT(#1,#20);", &[]),
        ("#2=IFCLOCALPLACEMENT(#1,#20);#3=IFCLOCALPLACEMENT(#1,#20);", &[]),
        ("#20=IFCAXIS2PLACEMENT3D(#21,#22,$);", &[]),
        ("#21=IFCCARTESIANPOINT((7.,8.,9.));", &[]),
        ("#22=IFCDIRECTION((0.,0.,1.));", &[1]),
        ("#4=IFCLOCALPLACEMENT(#1,#20);", &[]),
        ("#5=IFCLOCALPLACEMENT(#9,#20);#6=IFCLOCALPLACEMENT(#5,#20);", &[]),
        ("#6=IFCLOCALPLACEMENT(#5,#20);#7=IFCLOCALPLACEMENT(#5,#20);#7=IFCLOCALPLACEMENT(#8,#20);", &[]),
        ("#8=IFCLOCALPLACEMENT(#5,#20);", &[5]),
    ] {
        let out = scanner.process_chunk_internal(text.as_bytes(), offset, false);
        assert_eq!(out.col(COL_SHARED_PLACE_IDS), expected, "{text}");
        assert_eq!(out.truncated_record_count, 0);
        offset += text.len() as u64;
    }
}

const FALLBACK: &str = "#40=IFCMAPPEDITEM(#500,#2);\
    #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\
    #101=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#90));\
    #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#100));\
    #301=IFCWALL('0123456789abcdefghijk1',$,'Body',$,$,$,#201,$);";

// #16095: a bare solid must win over a mapped fallback even across chunk boundaries.
#[test]
fn bare_csg_primitives_beat_a_mapped_fallback() {
    for (item, expected_map) in [
        ("IFCRIGHTCIRCULARCYLINDER(#2,4.,2.)", 0),
        ("IFCRIGHTCIRCULARCONE(#2,4.,2.)", 0),
        ("IFCRECTANGULARPYRAMID(#2,2.,3.,4.)", 0),
        ("IFCPLANE(#2)", 500),
    ] {
        let src = format!("#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#90={item};{}",
            FALLBACK.replace("'SweptSolid'", "'CSG'"));
        for width in [1, src.len()] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut maps = Vec::new();
            for (i, chunk) in src.as_bytes().chunks(width).enumerate() {
                let out = scanner.process_chunk_internal(chunk, (i * width) as u64, false);
                maps.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
                assert_eq!(out.truncated_record_count, 0);
            }
            assert_eq!(maps, [expected_map], "{item} at chunk size {width}");
        }
    }
}

// #13169 r4897468318: only the dependencies seen by the end of pushChunk
// can inform that chunk's product rows. A later push cannot replay a product.
#[test]
fn forward_map_hints_report_loss_on_the_original_product() {
    let chain = [
        "#30=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,$,#27,$);",
        "#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));",
        "#26=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#24));",
        "#24=IFCMAPPEDITEM(#20,#25);",
    ];
    for split in 1..=chain.len() {
        let mut scanner = UnboundedStreamScanner::new(true);
        let first = chain[..split].concat();
        let out = scanner.process_chunk_internal(first.as_bytes(), 0, false);
        let complete = split == chain.len();
        assert_eq!(out.col(COL_PROD_IDS), &[30]);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[if complete { 20 } else { 0 }]);
        assert_eq!(out.truncated_record_count, 0, "split {split}");
        let later = scanner.process_chunk_internal(chain[split..].concat().as_bytes(), first.len() as u64, false);
        assert!(later.col(COL_PROD_IDS).is_empty());
        assert_eq!(later.truncated_record_count, 0);
        let tail = scanner.process_chunk_internal(&[], 0, true);
        assert!(tail.col(COL_PROD_IDS).is_empty());
        assert_eq!(tail.truncated_record_count, 0);
    }

    // Missing representation #101 might outrank a known fallback. Unknown
    // items in the weaker fallback cannot displace an eligible direct Body.
    for (text, products) in [
        (FALLBACK.replace("#101=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#90));", ""), 1),
        (format!("#90=IFCFACETEDBREP(#70);{}", FALLBACK.replace("#40=IFCMAPPEDITEM(#500,#2);", "")), 1),
        (format!("{FALLBACK}#302=IFCWALL($,$,$,$,$,$,#201,$);"), 2),
        (FALLBACK.replace("(#101,#100)", "(#101,#102,#103,#100)"), 1),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let out = scanner.process_chunk_internal(text.as_bytes(), 0, false);
        assert_eq!(out.col(COL_PROD_IDS).len(), products);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), vec![0; products]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169: a capped list can hide a stronger body from a later product.
#[test]
fn incomplete_representation_lists_remain_uncertain_across_chunks() {
    let prefix = "#40=IFCMAPPEDITEM(#500,#2);\
        #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\
        #90=IFCFACETEDBREP(#70);#91=IFCCARTESIANPOINT((1.,2.,3.));\
        #101=IFCSHAPEREPRESENTATION($,'Body','Brep',(#90));";
    let wall = b"#301=IFCWALL($,$,$,$,$,$,#201,$);";
    for extra in [false, true] {
        let mut reps = String::from(prefix);
        let mut refs = String::from("#100");
        for id in 2000..2031 {
            reps.push_str(&format!("#{id}=IFCSHAPEREPRESENTATION($,'Axis','Curve2D',(#91));"));
            refs.push_str(&format!(",#{id}"));
        }
        if extra { refs.push_str(",#101"); }
        reps.push_str(&format!("#201=IFCPRODUCTDEFINITIONSHAPE($,$,({refs}));"));
        let mut items = vec!["#91"; 64];
        if extra { items.push("#90"); }
        let body = format!("{prefix}#102=IFCSHAPEREPRESENTATION($,'Body','Brep',({}));\
            #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#102));", items.join(","));
        let weak = format!("{prefix}#102=IFCSHAPEREPRESENTATION($,'Body-FallBack','Brep',({}));\
            #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#102,#101));", items.join(","));
        for (text, weaker) in [(reps, false), (body, false), (weak, true)] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let first = scanner.process_chunk_internal(text.as_bytes(), 0, false);
            assert_eq!(first.truncated_record_count, u32::from(extra));
            let out = scanner.process_chunk_internal(wall, text.len() as u64, true);
            assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[if extra || weaker { 0 } else { 500 }]);
            assert_eq!(out.truncated_record_count, 0);
        }
    }
}

// #13169 r4897468365: no pending placement is needed to exercise this loss.
#[test]
fn representation_classifications_survive_placement_eviction() {
    for (kind, limit) in [
        ("IFCCARTESIANPOINT((1.,2.,3.))", 32_768),
        ("IFCDIRECTION((0.,0.,1.))", 8_192),
        ("IFCAXIS2PLACEMENT3D(#1,$,$)", 16_384),
    ] {
        for count in [limit, limit + 1, 65_537] {
            if count == 65_537 && limit != 32_768 { continue; }
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut first = format!("#90={kind};");
            for id in 1000..1000 + count - 1 {
                first.push_str(&format!("#{id}={kind};"));
            }
            let initial = scanner.process_chunk_internal(first.as_bytes(), 0, false);
            assert_eq!(initial.truncated_record_count, 0);
            let out = scanner.process_chunk_internal(FALLBACK.as_bytes(), first.len() as u64, false);
            if count > 65_536 {
                assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
                assert_eq!(out.truncated_record_count, 0);
            } else {
                assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[500], "{kind} x {count}");
                assert_eq!(out.truncated_record_count, 0);
            }
        }
    }
}

// #13169 r4897468401: apply the name budget after STEP decoding and only
// to the selected attribute. The prefix must end on a UTF-8 boundary.
#[test]
fn spatial_name_loss_is_counted_once_per_selected_name() {
    let exact = "a".repeat(256);
    let prefix = "b".repeat(255);
    for (name, long, expected, lost) in [
        (exact.clone(), "c".repeat(257), exact.clone(), 0),
        (format!("{exact}z"), String::new(), exact.clone(), 1),
        (format!("{prefix}é"), String::new(), prefix.clone(), 1),
        (String::new(), format!("{prefix}\\X2\\00E9\\X0\\"), prefix.clone(), 1),
        (String::new(), format!("{prefix}a"), format!("{prefix}a"), 0),
        ("é".repeat(128), String::new(), "é".repeat(128), 0),
        ("Name".to_owned(), "x".repeat(2_100), "Name".to_owned(), 0),
        (format!("{}abc''Z", "\\PA\\".repeat(511)), String::new(), "abc".to_owned(), 1),
    ] {
        let text = format!("#5=IFCBUILDINGSTOREY($,$,'{name}',$,$,$,$,'{long}',.ELEMENT.,12.5);");
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut losses = 0;
        let mut names = Vec::new();
        for (i, byte) in text.as_bytes().chunks(1).enumerate() {
            let out = scanner.process_chunk_internal(byte, i as u64, false);
            losses += out.truncated_record_count;
            names.extend(out.spatial_node_names);
        }
        assert_eq!(names, [expected]);
        assert_eq!(losses, lost);
    }
    let mut scanner = UnboundedStreamScanner::new(true);
    let text = format!("#5=IFCPROJECT($,$,$,$,$,'{exact}z',{}$,$,$);", " ".repeat(17_000));
    let out = scanner.process_chunk_internal(text.as_bytes(), 0, true);
    assert_eq!(out.spatial_node_names, [exact]);
    assert_eq!(out.truncated_record_count, 1, "body and LongName share one record");
}

// #13169: drawability depends on the item type even when the body budget is zero.
#[test]
fn skipped_body_items_still_select_drawable_representations() {
    for (item, map) in [("IFCFACETEDBREP(#70)", 0), ("IFCPOLYLINE((#1,#2))", 500),
                        ("IFCBSPLINECURVEWITHKNOTS(1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)", 500)] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let text = format!("#90={item};{FALLBACK}");
        let out = scanner.process_chunk_internal(text.as_bytes(), 0, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[map], "{item}");
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169 r4899710544: both products share the exact same shape and item.
// Splitting the input must not bake the first product's decision into #90.
const FACE_SHAPES: &str = "#40=IFCMAPPEDITEM(#500,#2);\
    #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\
    #101=IFCSHAPEREPRESENTATION($,'Body','SurfaceModel',(#90));\
    #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#100));";
const FACE_PRODUCTS: &str = "#301=IFCWALL($,$,$,$,$,$,#201,$);\
    #302=IFCSTRUCTURALSURFACEMEMBER($,$,$,$,$,$,#201,.SHELL.,$);\
    #303=IFCWALL($,$,$,$,$,$,#201,$);";

fn check_face_hints(item: &str, expected: &[u32]) {
    let src = format!("#90={item};{FACE_SHAPES}{FACE_PRODUCTS}");
    for width in [1, 17, src.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut products = Vec::new();
        let mut hints = Vec::new();
        for (i, chunk) in src.as_bytes().chunks(width).enumerate() {
            let offset = i * width;
            let out = scanner.process_chunk_internal(chunk, offset as u64, offset + chunk.len() == src.len());
            products.extend_from_slice(out.col(COL_PROD_IDS));
            hints.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
            assert_eq!(out.truncated_record_count, 0, "{item} width {width}");
        }
        assert_eq!(products, [301, 302, 303]);
        assert_eq!(hints, expected, "{item} width {width}");
    }
}

#[test]
fn shared_face_draws_only_for_a_structural_member() {
    check_face_hints("IFCFACE((#70))", &[500, 0, 500]);
}

#[test]
fn standalone_bounds_and_shells_leave_the_mapped_fallback() {
    for item in ["IFCFACEOUTERBOUND(#70,.T.)", "IFCFACEBOUND(#70,.T.)",
                 "IFCCLOSEDSHELL((#70))", "IFCOPENSHELL((#70))"] {
        check_face_hints(item, &[500, 500, 500]);
    }
}

#[test]
fn builtin_face_processors_draw_for_both_products() {
    for item in ["IFCFACESURFACE((#70),#71,.T.)", "IFCADVANCEDFACE((#70),#71,.T.)"] {
        check_face_hints(item, &[0, 0, 0]);
    }
}

// #13169 r4899710544: a member-only item tag cannot reserve any map ID
// or reuse the flag that deduplicates a product's earlier loss.
#[test]
fn member_flag_preserves_all_map_bits_and_product_loss() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let src = format!("#90=IFCMAPPEDITEM(#4294967295,#2);{FACE_SHAPES}{FACE_PRODUCTS}\
        #304=IFCSTRUCTURALSURFACEMEMBER($,$,$,$,$,#4294967296,#999,.SHELL.,$);");
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[u32::MAX, u32::MAX, u32::MAX, 0]);
    // #14994: the three absent placements are unknown too, but only #304 was refused.
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[301, 302, 303, 304]);
    assert_eq!(out.truncated_record_count, 1);
}

// #14048 (was #13169 r4899710544): faces are skipped-body topology with a
// budget of their own. A flood of other non-drawables cannot evict one, and
// a redefinition still updates its drawability. Nothing here is a loss.
#[test]
fn member_faces_keep_their_own_classification_budget() {
    let mut src = format!("#90=IFCFACE((#70));{FACE_SHAPES}");
    for id in 1000..1000 + 2 * 16_384 {
        src.push_str(&format!("#{id}=IFCPOLYLINE((#1,#2));"));
    }
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    assert_eq!(first.truncated_record_count, 0);
    let mut offset = src.len() as u64;
    let faces = scanner.process_chunk_internal(FACE_PRODUCTS.as_bytes(), offset, false);
    assert_eq!(faces.col(COL_PROD_REP_MAP_IDS), &[500, 0, 500], "the face still draws for the member");
    assert_eq!(faces.truncated_record_count, 0);
    offset += FACE_PRODUCTS.len() as u64;
    let next = format!("#91=IFCFACE((#70));#90=IFCOPENSHELL((#70));{FACE_PRODUCTS}");
    let out = scanner.process_chunk_internal(next.as_bytes(), offset, true);
    assert_eq!(out.truncated_record_count, 0);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[500, 500, 500]);
}

// #14048: B-rep topology (loops, bounds, faces) is written by the million.
// It used to fill the one classification table, after which every further
// item counted as a truncated record. It must neither do that nor evict the
// classification of a body's own direct item.
#[test]
fn brep_topology_flood_neither_counts_loss_nor_evicts_body_items() {
    let mut flood = String::from("#90=IFCPOLYLINE((#1,#2));");
    for id in 1000..1000 + 3 * 16_384 {
        let record = match id % 3 {
            0 => "IFCPOLYLOOP((#1,#2,#3))",
            1 => "IFCFACEOUTERBOUND(#70,.T.)",
            _ => "IFCFACE((#70))",
        };
        flood.push_str(&format!("#{id}={record};"));
    }
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(flood.as_bytes(), 0, false);
    assert_eq!(out.truncated_record_count, 0);
    let wall = scanner.process_chunk_internal(FALLBACK.as_bytes(), flood.len() as u64, true);
    assert_eq!(wall.col(COL_PROD_REP_MAP_IDS), &[500], "the known polyline still yields to the fallback");
    assert_eq!(wall.truncated_record_count, 0);
}

// #14048 (was #13169): a full classification table retires its oldest
// generation instead of refusing every later item. Classifying is never a
// loss; only a product that references an evicted item reports one.
#[test]
fn non_drawable_generations_evict_oldest_and_charge_only_affected_products() {
    let polylines = |ids: std::ops::Range<u32>| -> String {
        ids.map(|id| format!("#{id}=IFCPOLYLINE((#1,#2));")).collect()
    };
    // #90 plus 16,383 fill one generation; 16,384 more retire it intact.
    let src = format!("#90=IFCPOLYLINE((#1,#2));{}{}", polylines(1000..17_383), polylines(20_000..36_384));
    let mut scanner = UnboundedStreamScanner::new(true);
    let full = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    assert_eq!(full.truncated_record_count, 0, "classifying never counts a loss");
    let mut offset = src.len() as u64;
    let kept = scanner.process_chunk_internal(FALLBACK.as_bytes(), offset, false);
    assert_eq!(kept.col(COL_PROD_REP_MAP_IDS), &[500], "the retired generation still answers");
    assert_eq!(kept.truncated_record_count, 0);
    offset += FALLBACK.len() as u64;
    // One more drops the generation holding #90.
    let one = b"#40000=IFCPOLYLINE((#1,#2));";
    let evicted = scanner.process_chunk_internal(one, offset, false);
    assert_eq!(evicted.truncated_record_count, 0);
    assert_eq!(scanner.inner.m(super::wire::M_NON_DRAWABLE).len(), 1, "the live generation restarted");
    offset += one.len() as u64;
    let affected = scanner.process_chunk_internal(FALLBACK.as_bytes(), offset, true);
    assert_eq!(affected.col(COL_PROD_REP_MAP_IDS), &[0]);
    assert_eq!(affected.truncated_record_count, 0, "evicting a map hint does not report a partial index");
}

// #13169: omitted spatial rows must not consume pending placement capacity.
#[test]
fn omitted_storeys_leave_room_for_real_roots_and_products() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let mut offset = 0;
    for batch in 0..2 {
        let mut rows = String::new();
        for i in 0..16_384 {
            let id = 1000 + batch * 16_384 + i;
            let place = if batch == 0 { "$".to_owned() } else { format!("#{}", 50_000 + i) };
            rows.push_str(&format!("#{id}=IFCBUILDINGSTOREY($,$,$,$,$,{place},$,$,.ELEMENT.,0.);"));
        }
        let out = scanner.process_chunk_internal(rows.as_bytes(), offset, false);
        assert_eq!(out.spatial_node_kinds.len(), if batch == 0 { 16_384 } else { 0 });
        assert_eq!(out.truncated_record_count, if batch == 0 { 0 } else { 16_384 });
        offset += rows.len() as u64;
    }
    let next = b"#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
                 #3=IFCLOCALPLACEMENT($,#2);#4=IFCBUILDING($,$,$,$,$,#3,#99,$,.ELEMENT.,$,$,$);";
    let out = scanner.process_chunk_internal(next, offset, true);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[3]);
    assert_eq!(out.col(COL_PROD_IDS), &[4]);
    assert_eq!(out.truncated_record_count, 1, "only the building summary was omitted");
}

// #13169: a defined root waiting for its axis must survive placement cache eviction.
#[test]
fn pending_root_survives_placement_eviction() {
    for unrelated in [0, 16_385] {
        let mut scanner = UnboundedStreamScanner::new(true);
        scanner.seed_shared_placements(&[1], &[0], &[1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0.]);
        let mut first = String::from("#10=IFCLOCALPLACEMENT($,#20);\n");
        for id in 100..100 + unrelated {
            first.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#1,#2);\n"));
        }
        let pending = scanner.process_chunk_internal(first.as_bytes(), 0, false);
        assert!(pending.col(COL_SHARED_PLACE_IDS).is_empty());
        assert_eq!(pending.truncated_record_count, 0);
        let axis = b"#20=IFCAXIS2PLACEMENT3D(#21,$,$);#21=IFCCARTESIANPOINT((7.,8.,9.));";
        let ready = scanner.process_chunk_internal(axis, first.len() as u64, false);
        assert_eq!(ready.col(COL_SHARED_PLACE_IDS), &[10], "{unrelated} other placements");
        assert_eq!([ready.shared_place_mats[3], ready.shared_place_mats[7], ready.shared_place_mats[11]], [7., 8., 9.]);
        assert_eq!(ready.truncated_record_count, 0);
        assert_eq!(scanner.scratch_slot_counts().1, 1);
        let wall = format!("{DIRECT_SHAPE}#30=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#10,#99,$);");
        let out = scanner.process_chunk_internal(wall.as_bytes(), (first.len() + axis.len()) as u64, true);
        assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
        assert_eq!(out.prod_world_xyz, [7.0, 8.0, 9.0]);
        assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #15083 (was #13169): evicting an unpublished pending placement whose scratch
// dependency was dropped leaves its product with prodUnresolvedParent for late
// lookup without reporting a partial index; the unrelated root still promotes.
#[test]
fn unpublished_pending_dependency_eviction_leaves_product_unresolved() {
    for (kind, count) in [
        ("IFCAXIS2PLACEMENT3D(#21,$,$)", 16_385),
        ("IFCCARTESIANPOINT((1.,2.,3.))", 32_769),
        ("IFCDIRECTION((0.,0.,1.))", 8_193),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut first = String::from(
            "#10=IFCLOCALPLACEMENT($,#20);#11=IFCLOCALPLACEMENT($,#30);\
             #20=IFCAXIS2PLACEMENT3D(#21,#22,#23);\
             #21=IFCCARTESIANPOINT((1.,2.,3.));#22=IFCDIRECTION((0.,0.,1.));",
        );
        for id in 100..100 + count {
            first.push_str(&format!("#{id}={kind};"));
        }
        let pending = scanner.process_chunk_internal(first.as_bytes(), 0, false);
        assert!(pending.col(COL_SHARED_PLACE_IDS).is_empty());
        assert_eq!(pending.truncated_record_count, 0);
        let next = format!(
            "{DIRECT_SHAPE}#23=IFCDIRECTION((1.,0.,0.));#30=IFCAXIS2PLACEMENT3D(#31,$,$);\
             #31=IFCCARTESIANPOINT((1.,2.,3.));\
             #40=IFCWALL($,$,$,$,$,#10,#99,$);#41=IFCWALL($,$,$,$,$,#11,#99,$);"
        );
        let out = scanner.process_chunk_internal(next.as_bytes(), first.len() as u64, false);
        assert_eq!(out.truncated_record_count, 0, "{kind}");
        assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[11], "{kind}");
        assert_eq!(out.col(COL_PROD_IDS), &[40, 41], "{kind}");
        assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[10, 0], "{kind}");
        let end = scanner.process_chunk_internal(&[], (first.len() + next.len()) as u64, true);
        assert_eq!(end.truncated_record_count, 0);
    }
}

// #13169 r4898530924: a trailing slash may be the first half of a comment opener.
#[test]
fn fragment_reports_an_unfinished_comment_opener() {
    for (fragment, src) in [
        (true, "#1=IFCWALL($);/"),
        (false, "DATA;#1=IFCWALL($);ENDSEC;END-ISO-10303-21;/"),
    ] {
        for tail in ["", "* trailing */"] {
            let mut scanner = UnboundedStreamScanner::new(fragment);
            let first = scanner.process_chunk_internal(src.as_bytes(), 0, false);
            assert_eq!(first.entity_count, 1);
            assert!(!first.truncated_eof);
            for (i, piece) in tail.as_bytes().chunks(1).enumerate() {
                scanner.process_chunk_internal(piece, (src.len() + i) as u64, false);
            }
            let end = scanner.process_chunk_internal(&[], (src.len() + tail.len()) as u64, true);
            assert_eq!(end.truncated_eof, tail.is_empty(), "{fragment} {tail:?}");
        }
    }
}

// #13169: ENDSEC closes one section. Only the file terminator closes the exchange.
#[test]
fn whole_file_requires_a_complete_terminator() {
    let scan = |src: &str, fragment, width| {
        let mut scanner = UnboundedStreamScanner::new(fragment);
        let mut count = 0;
        for (i, chunk) in src.as_bytes().chunks(width).enumerate() {
            count += scanner.process_chunk_internal(chunk, (i * width) as u64, false).entity_count;
        }
        (count, scanner.process_chunk_internal(&[], src.len() as u64, true).truncated_eof)
    };
    let file = "ISO-10303-21;HEADER;ENDSEC;DATA;#1=IFCWALL('END-ISO-10303-21;');ENDSEC;\
                DATA('second',('IFC4'));#2=IFCWALL($);ENDSEC;";
    let end = "END-ISO-10303-21;";
    for width in [1, 5, 19, 256] {
        assert_eq!(scan(&format!("{file}{end} /* trailing */"), false, width), (2, false));
        assert_eq!(scan("#2=IFCWALL($);", true, width), (1, false));
        for n in 0..end.len() {
            assert_eq!(scan(&format!("{file}{}", &end[..n]), false, width), (2, true), "prefix {n}");
        }
        for fake in ["/* END-ISO-10303-21; */", "'END-ISO-10303-21;';", "XEND-ISO-10303-21;",
                     "END-ISO-10303-21X;", "END-ISO-10303-21;DATA;ENDSEC;", "END-ISO-10303-21;/*",
                     "END-ISO-10303-21;END-ISO-10303-21;", "END-ISO-10303-21; /* ok */ DATA;ENDSEC;END-ISO-10303-21;"] {
            assert_eq!(scan(&format!("{file}{fake}"), false, width), (2, true), "{fake}");
        }
    }
    assert_eq!(scan("DATA;ENDSEC;", false, 1), (0, true));
    assert_eq!(scan("DATA;END-ISO-10303-21;", false, 1), (0, true));
    assert_eq!(scan("HEADER;ENDSEC;END-ISO-10303-21;", false, 1), (0, true));
}

// #13169: long strings cannot grow the streamed prefix or per-record
// auxiliary vectors. A relationship still streams its references normally.
#[test]
fn streamed_relationship_repeated_long_strings_stay_bounded() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let head = b"#1=IFCRELDEFINESBYPROPERTIES('0123456789abcdefghijkl',$,(";
    scanner.process_chunk_internal(head, 0, false);
    let mut offset = head.len() as u64;
    let part = format!("'{}',", "x".repeat(2100));
    let scratch: usize = scanner.inner.vecs.iter().map(Vec::len).sum();
    for _ in 0..64 {
        scanner.process_chunk_internal(part.as_bytes(), offset, false);
        offset += part.len() as u64;
        assert!(scanner.inner.rec_body.len() <= 128);
        assert_eq!(scanner.inner.vecs.iter().map(Vec::len).sum::<usize>(), scratch);
    }
    let out = scanner.process_chunk_internal(b"$),$,(#30,#31),#32);", offset, true);
    assert_eq!(out.col(COL_GUID_IDS), &[1]);
    assert_eq!(out.col(COL_PROP_KEYS), &[30, 31]);
    assert_eq!(out.col(COL_PROP_VALS), &[32, 32]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169: leading trivia must not consume a streamed relationship's GUID budget.
#[test]
fn streamed_guid_survives_leading_trivia() {
    let guid = "0123456789abcdefghijkl";
    let hash = guid.bytes().fold(0xcbf29ce484222325u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
    });
    for trivia in [String::new(), " ".repeat(128), " /* 'fake' #90, */\n".repeat(160)] {
        let record = format!("#1=IFCRELDEFINESBYPROPERTIES({trivia}'{guid}',$,'{}',$,(#30,#31),#32);", "x".repeat(256));
        for width in [1, 7, 4096] {
            let mut scanner = UnboundedStreamScanner::new(true);
            let mut chunks = record.as_bytes().chunks(width).enumerate().peekable();
            while let Some((i, chunk)) = chunks.next() {
                let out = scanner.process_chunk_internal(chunk, (i * width) as u64, false);
                assert_eq!(out.truncated_record_count, 0);
                if chunks.peek().is_none() {
                    assert_eq!(out.col(COL_PROP_KEYS), &[30, 31]);
                    assert_eq!(out.col(COL_PROP_VALS), &[32, 32]);
                    assert_eq!(out.col(COL_GUID_IDS), &[1], "{} bytes of trivia", trivia.len());
                    assert_eq!(out.col(COL_GUID_HASH_LO), &[hash as u32]);
                    assert_eq!(out.col(COL_GUID_HASH_LO + 1), &[(hash >> 32) as u32]);
                }
            }
        }
    }
}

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
    assert!(!tail.truncated_eof, "a complete exchange file must not flag truncated_eof");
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
    for (block, first, last) in [
        (blocks[0], "#10=IFCPROJECT", "#28=IFCSHAPEREPRESENTATION"),
        (blocks[1], "#27=IFCPRODUCTDEFINITIONSHAPE", "#4294967295=IFCCARTESIANPOINT"),
    ] {
        let start = SAMPLE_IFC.find(first).unwrap();
        let last_start = SAMPLE_IFC.find(last).unwrap();
        let end = last_start + SAMPLE_IFC[last_start..].find(';').unwrap() + 1;
        assert_eq!(block.2, base_64 + start as u64);
        assert_eq!(block.3 as usize, end - start);
    }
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
    let ifc = b"DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n#11339587=IFCCARTESIANPOINT((1.,0.,0.));\n#11339589=IFCLOCALPLACEMENT($,#11339587);\n#5670001=IFCCARTESIANPOINT((0.,0.,0.));\n#5670002=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n";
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
END-ISO-10303-21;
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
    let cyclic = b"DATA;\n#1=IFCCARTESIANPOINT((1.,2.,3.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT(#3,#2);\n#4=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#3,#99,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let mut s3 = UnboundedStreamScanner::new(false);
    let out = s3.process_chunk_internal(cyclic, 0, true);
    assert_eq!(out.col(COL_PROD_IDS), &[4]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[3]);

    // 4. Local placement referencing an absent/evicted axis must report unresolved != 0, never silent identity.
    let missing_axis = b"DATA;\n#3=IFCLOCALPLACEMENT($,#99999);\n#4=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#3,#99,$);\nENDSEC;\nEND-ISO-10303-21;\n";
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
         ENDSEC;\nEND-ISO-10303-21;\n"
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
fn data_headers_respect_comments_and_parameters() {
    // (#13169) Parameterized DATA headers and comment-separated DATA headers (core header vectors).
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
            "ISO-10303-21;\nHEADER;\nMETADATA;\nFILE_DESCRIPTION(('#99=IFCWALL($);'),'2;1');\nENDSEC;\n{marker}\n#1=IFCCARTESIANPOINT((0.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n"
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
}

#[test]
fn incomplete_sections_flag_truncated_eof() {
    // (#13169) Missing ENDSEC or truncated HEADER at EOF must flag truncated_eof in whole-file mode.
    let mut s_unclosed = UnboundedStreamScanner::new(false);
    let _ = s_unclosed.process_chunk_internal(b"DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n", 0, false);
    assert!(s_unclosed.process_chunk_internal(&[], 0, true).truncated_eof, "missing ENDSEC must set truncated_eof");

    let mut s_hdr_only = UnboundedStreamScanner::new(false);
    let _ = s_hdr_only.process_chunk_internal(b"ISO-10303-21;\nHEADER;\n", 0, false);
    assert!(s_hdr_only.process_chunk_internal(&[], 0, true).truncated_eof, "incomplete HEADER without DATA/ENDSEC must set truncated_eof");

    // 2b. A record >256 KiB following a small record gets its own dedicated block.
    let giant_pad = " ".repeat(270_000);
    let giant_ifc = format!(
        "DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCFACETEDBREP({giant_pad}#1);\n#3=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut s_giant = UnboundedStreamScanner::new(false);
    let out_g = s_giant.process_chunk_internal(giant_ifc.as_bytes(), 0, true);
    assert!(!out_g.truncated_eof);
    assert_eq!(out_g.col(COL_BLOCK_MIN_IDS), &[1, 2, 3], ">256 KiB record #2 must occupy its own block");
    assert_eq!(out_g.col(COL_BLOCK_MAX_IDS), &[1, 2, 3]);
}

#[test]
fn step_names_and_tilted_frames_use_canonical_decoding() {
    // (#13169) STEP string escape decoding in spatial names (Br\X2\00FC\X0\cke -> Brücke)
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
END-ISO-10303-21;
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
}

#[test]
fn forward_maps_survive_large_descriptions_and_streamed_relationships() {
    // (#13169) Forward-referenced IFCMAPPEDITEM & IFCSHAPEREPRESENTATION + giant Description + huge streamed rels.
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
         #99=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #26=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#99,#24));\n\
         #24=IFCMAPPEDITEM(#20,#25);\n\
         #20=IFCREPRESENTATIONMAP(#2,#21);\n\
         #30=IFCWALL('0123456789abcdefghijkl',$,'W','{huge_desc}',$,#3,#27,$);\n\
         #40=IFCRELDEFINESBYPROPERTIES('1123456789abcdefghijkl',$,$,$,({big_prop_refs}),#50);\n\
         #41=IFCRELAGGREGATES('2123456789abcdefghijkl',$,$,$,#60,({big_prop_refs}));\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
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
    assert_eq!(trunc_recs, 1, "only the 100k-child IFCRELAGGREGATES should hit the 65,536 spatial edge cap");
    assert_eq!(prod_ids, vec![30], "20KB Description must not drop product");
    assert_eq!(prod_maps, vec![20], "forward-referenced #26/#24 must still resolve #20");
    assert_eq!(prop_count, 100_000, "100,000-element IFCRELDEFINESBYPROPERTIES must emit all edges");
    assert_eq!(agg_count, 65_536, "IFCRELAGGREGATES edges must stay strictly capped at 65,536 (<1 MiB spatial summary)");
}

#[test]
fn shared_placement_survives_point_eviction() {
    // (#13169) Fallback to shared_placements when point_spans is evicted between chunks.
    let mut s_evict = UnboundedStreamScanner::new(false);
    let mut chunk1 = String::from("DATA;\n#1=IFCCARTESIANPOINT((7.,8.,9.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n");
    for i in 10..33_000u32 {
        chunk1.push_str(&format!("#{i}=IFCCARTESIANPOINT((0.,0.,0.));\n"));
    }
    let _ = s_evict.process_chunk_internal(chunk1.as_bytes(), 0, false);
    let chunk2 = b"#50000=IFCWALL('5123456789abcdefghijkl',$,'AfterEvict',$,$,#3,#99,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let out2 = s_evict.process_chunk_internal(chunk2, chunk1.len() as u64, true);
    assert_eq!(out2.col(COL_PROD_IDS), &[50000]);
    assert_eq!(out2.col(COL_PROD_UNRESOLVED_PARENT), &[0], "shared placement must resolve after point_spans eviction");
    assert!((out2.prod_world_xyz[0] - 7.0).abs() < 1e-3);
    assert!((out2.prod_world_xyz[1] - 8.0).abs() < 1e-3);
    assert!((out2.prod_world_xyz[2] - 9.0).abs() < 1e-3);
}

#[test]
fn oversized_records_report_body_or_span_loss() {
    // (#13169) Explicitly report truncated_record_count when a non-skipped record exceeds its body cap
    //    or when a single record's byte span overflows u32::MAX (>4 GiB).
    let huge_non_string = format!("DATA;\n#1=IFCCARTESIANPOINT(({}));\nENDSEC;\nEND-ISO-10303-21;\n", "0.,".repeat(80));
    let mut s_trunc = UnboundedStreamScanner::new(false);
    let out_trunc = s_trunc.process_chunk_internal(huge_non_string.as_bytes(), 0, true);
    assert_eq!(out_trunc.truncated_record_count, 1, "oversized non-skipped record must increment truncated_record_count");

    let mut s_4g = UnboundedStreamScanner::new(false);
    let _ = s_4g.process_chunk_internal(b"DATA;\n#1=IFCFACETEDBREP(", 0, false);
    let out_4g = s_4g.process_chunk_internal(b"#2);\nENDSEC;\nEND-ISO-10303-21;\n", 5_000_000_000, true);
    assert_eq!(out_4g.truncated_record_count, 1, ">4 GiB single record saturating u32 block length must set truncated_record_count");
}

#[test]
fn comments_and_planar_placements_preserve_body_and_property_references() {
    // (#13169) Leading/trailing comments in attributes (#1 name & #5 ref), vertical-tab STEP space
    //    in DATA\x0B; and #1\x0B=..., IfcAxis2Placement2D, Body over FootPrint repMap, and IFC4 IFCPROPERTYSETDEFINITIONSET.
    let ifc = "DATA\x0B;\n\
        #1\x0B=IFCPROJECT('0123456789abcdefghijkl',$,/*x*/'Tower'/*y*/,$,$,$,$,$,$);\n\
        #2=IFCCARTESIANPOINT((7.,8.));\n\
        #3=IFCAXIS2PLACEMENT2D(#2,$);\n\
        #4=IFCLOCALPLACEMENT(/*p*/$,/*r*/#3);\n\
        #20=IFCREPRESENTATIONMAP(#3,#21);\n\
        #40=IFCREPRESENTATIONMAP(#3,#41);\n\
        #22=IFCMAPPEDITEM(#20,#25);\n\
        #42=IFCMAPPEDITEM(#40,#25);\n\
        #23=IFCSHAPEREPRESENTATION($,'FootPrint','MappedRepresentation',(#42));\n\
        #99=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #24=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#99,#22));\n\
        #27=IFCPRODUCTDEFINITIONSHAPE($,$,(#23,#24));\n\
        #52=IFCWALL('1123456789abcdefghijkl',$,'W2D',$,$,/*pl*/#4,#27,$);\n\
        #60=IFCRELDEFINESBYPROPERTIES('2123456789abcdefghijkl',$,$,$,(#52),IFCPROPERTYSETDEFINITIONSET((#82,#83)));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s = UnboundedStreamScanner::new(false);
    let out = s.process_chunk_internal(ifc.as_bytes(), 0, true);
    assert!(!out.truncated_eof);
    assert_eq!(out.spatial_node_names, vec!["Tower"]);
    assert_eq!(out.col(COL_PROD_IDS), &[52]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[0], "IfcAxis2Placement2D must resolve locally");
    assert!((out.prod_world_xyz[0] - 7.0).abs() < 1e-4 && (out.prod_world_xyz[1] - 8.0).abs() < 1e-4 && out.prod_world_xyz[2].abs() < 1e-4);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[20], "Body mapped item #20 must beat earlier FootPrint mapped item #40");
    let prop_pairs: Vec<(u32, u32)> = out.col(COL_PROP_KEYS).iter().copied().zip(out.col(COL_PROP_VALS).iter().copied()).collect();
    assert_eq!(prop_pairs, vec![(52, 82), (52, 83)], "IFC4 IFCPROPERTYSETDEFINITIONSET must emit edges for every member");
}

#[test]
fn unfinished_second_data_header_is_incomplete() {
    // (#13169) Unfinished second DATA( header after closed DATA must set truncated_eof = true.
    let mut s_pend = UnboundedStreamScanner::new(false);
    let out_pend = s_pend.process_chunk_internal(b"DATA;ENDSEC;DATA(", 0, true);
    assert!(out_pend.truncated_eof, "unfinished DATA( after closed DATA must report truncated_eof");
}

#[test]
fn unfinished_containment_does_not_publish_edges() {
    // (#13169) Truncated IFCRELAGGREGATES without terminating ';' must NOT emit provisional edges.
    let mut s_agg = UnboundedStreamScanner::new(false);
    let out_a1 = s_agg.process_chunk_internal(b"DATA;\n#1=IFCRELAGGREGATES('0123456789abcdefghijkl',$,$,$,#2,(#3,", 0, false);
    assert!(out_a1.col(COL_AGG_PARENTS).is_empty(), "incomplete IFCRELAGGREGATES must not emit edges before ';'");
    let out_a2 = s_agg.process_chunk_internal(&[], 0, true);
    assert!(out_a2.truncated_eof);
    assert!(out_a2.col(COL_AGG_PARENTS).is_empty());
}

#[test]
fn clipped_x4_name_preserves_decoded_prefix() {
    // (#13169) Long \X4\ spatial name (>1536 bytes and >2048 bytes) must decode cleanly without leaking raw \X4\ text.
    let emojis_192 = "0001F600".repeat(192);
    let emojis_300 = "0001F600".repeat(300);
    let ifc_esc = format!(
        "DATA;\n\
         #1=IFCPROJECT('0123456789abcdefghijkl',$,'\\X4\\{emojis_192}\\X0\\',$,$,$,$,$,$);\n\
         #2=IFCSITE('1123456789abcdefghijkl',$,'\\X4\\{emojis_300}\\X0\\',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut s_esc = UnboundedStreamScanner::new(false);
    let out_esc = s_esc.process_chunk_internal(ifc_esc.as_bytes(), 0, true);
    assert_eq!(out_esc.spatial_node_names.len(), 2);
    for name in &out_esc.spatial_node_names {
        assert!(!name.contains("\\X4\\"), "decoded spatial name must not leak raw \\X4\\ escape: {name}");
        assert!(name.starts_with('\u{1F600}'), "expected decoded emoji prefix, got {name}");
    }
}

// #13169 r4900752607: a known direct shape isolates the placement loss.
// Split inside each token so even a valid prefix cannot decide the result.
#[test]
fn refused_wall_placement_with_known_shape_reports_one_loss() {
    for (left, right) in [("#429496729", "6"), ("$", "X"), ("#10", "X"), ("#", "0")] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let prefix = format!("{DIRECT_SHAPE}#31=IFCWALL($,$,$,$,$,{left}");
        let first = scanner.process_chunk_internal(prefix.as_bytes(), 0, false);
        assert!(first.col(COL_PROD_IDS).is_empty());
        assert_eq!(first.truncated_record_count, 0);
        let suffix = format!("{right},#99,$);");
        let out = scanner.process_chunk_internal(suffix.as_bytes(), prefix.len() as u64, true);
        assert_eq!(out.col(COL_PROD_IDS), &[31]);
        assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[31]);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
        assert_eq!(out.oversized_id_count, 0);
        assert_eq!(out.truncated_record_count, 1, "{left}{right}");
    }
}

// #13169 r4900752607: loss before placement parsing and uncertainty
// during deferred shape resolution must each share the wall's charge.
#[test]
fn refused_wall_placement_shares_prior_and_deferred_losses() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let wall = b"#31=IFCWALL($,$,$,$,$,$X,#99,$);";
    let first = scanner.process_chunk_internal(wall, 0, false);
    assert_eq!(first.col(COL_PROD_IDS), &[31]);
    assert_eq!(first.col(COL_PROD_UNRESOLVED_PARENT), &[31]);
    assert_eq!(first.truncated_record_count, 1);
    let next = format!("{DIRECT_SHAPE}#32=IFCWALL($,$,$,$,$,#4294967296,#99,$){};", " ".repeat(17_000));
    let out = scanner.process_chunk_internal(next.as_bytes(), wall.len() as u64, true);
    assert_eq!(out.col(COL_PROD_IDS), &[32]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[32]);
    assert_eq!(out.oversized_id_count, 0);
    assert_eq!(out.truncated_record_count, 1);
}

// #13169 r4900752607: absent, resolved and forward placement references
// remain distinct from refused tokens.
#[test]
fn valid_and_absent_wall_placements_add_no_loss() {
    let src = format!(
        "{DIRECT_SHAPE}#1=IFCCARTESIANPOINT((1.,2.,3.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
         #10=IFCLOCALPLACEMENT($,#2);#30=IFCWALL($,$,$,$,$,$,#99,$);\
         #31=IFCWALL($,$,$,$,$,#10,#99,$);#32=IFCWALL($,$,$,$,$,#42,#99,$);"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_IDS), &[30, 31, 32]);
    assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[30, 0, 42]);
    assert_eq!(&out.prod_world_xyz[3..6], &[1., 2., 3.]);
    assert_eq!(out.oversized_id_count, 0);
    assert_eq!(out.truncated_record_count, 0);
}

#[test]
fn refused_placement_references_remain_unresolved() {
    // (#13169) Refused placement references (#4294967296) on LocalPlacement parent, Axis direction, and Product placement must stay unresolved.
    let ifc_refused = "DATA;\n\
        #1=IFCCARTESIANPOINT((5.,6.,7.));\n\
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
        #3=IFCLOCALPLACEMENT(#4294967296,#2);\n\
        #4=IFCAXIS2PLACEMENT3D(#1,#4294967296,$);\n\
        #5=IFCLOCALPLACEMENT($,#4);\n\
        #10=IFCWALL('0123456789abcdefghijkl',$,'BadParent',$,$,#3,#99,$);\n\
        #11=IFCWALL('1123456789abcdefghijkl',$,'BadDir',$,$,#5,#99,$);\n\
        #12=IFCWALL('2123456789abcdefghijkl',$,'BadProdPlace',$,$,#4294967296,#99,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_ref = UnboundedStreamScanner::new(false);
    let out_ref = s_ref.process_chunk_internal(ifc_refused.as_bytes(), 0, true);
    assert_eq!(out_ref.col(COL_PROD_IDS), &[10, 11, 12]);
    assert_eq!(out_ref.col(COL_PROD_UNRESOLVED_PARENT), &[3, 5, 12], "refused placement refs must never silently fall back to $ / identity");
}

#[test]
fn repeated_axes_and_placements_reuse_slots() {
    // (#13169) Repeated axis & placement IDs across chunks must reuse slots rather than growing backing vectors unboundedly.
    let mut s_dup = UnboundedStreamScanner::new(false);
    let dup_chunk = b"DATA;\n#1=IFCCARTESIANPOINT((1.,2.,3.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n";
    let _ = s_dup.process_chunk_internal(dup_chunk, 0, false);
    for k in 1..20u64 {
        let _ = s_dup.process_chunk_internal(b"#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n", k * 100, false);
    }
    assert_eq!(s_dup.scratch_slot_counts(), (1, 1), "duplicate axis/placement IDs must reuse slots without unbounded vector growth");
}

#[test]
fn blocks_split_across_large_offset_gaps() {
    // (#13169) Two short monotonic records separated by >4 GiB gap must split into two blocks (never clamp blockLens).
    let mut s_gap = UnboundedStreamScanner::new(false);
    let b1 = s_gap.process_chunk_internal(b"DATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n", 0, false);
    let b2 = s_gap.process_chunk_internal(b"#2=IFCCARTESIANPOINT((1.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n", 5_000_000_000, true);
    let total_blocks = b1.col(COL_BLOCK_MIN_IDS).len() + b2.col(COL_BLOCK_MIN_IDS).len();
    assert_eq!(total_blocks, 2, ">4 GiB gap between #1 and #2 must split into two separate blocks");
    assert_eq!(b2.truncated_record_count, 0);
    assert_eq!(b2.col(COL_BLOCK_MIN_IDS), &[1, 2]);
    assert_eq!(b2.col(COL_BLOCK_LENS)[1], 33);
}

#[test]
fn descending_storey_ids_produce_sorted_counts() {
    // (#13169) Descending IFCRELCONTAINEDINSPATIALSTRUCTURE storey IDs must aggregate cleanly in sorted order.
    let mut desc_ifc = String::from("DATA;\n");
    for i in (1..=200u32).rev() {
        desc_ifc.push_str(&format!("#{}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0123456789abcdefghijkl',$,$,$,(#999),#{});\n", 1000 + i, i));
    }
    desc_ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let mut s_desc = UnboundedStreamScanner::new(false);
    let out_desc = s_desc.process_chunk_internal(desc_ifc.as_bytes(), 0, true);
    assert_eq!(out_desc.col(COL_SPATIAL_CONTAIN_IDS).len(), 200);
    assert_eq!(out_desc.col(COL_SPATIAL_CONTAIN_IDS)[0], 1);
    assert_eq!(out_desc.col(COL_SPATIAL_CONTAIN_IDS)[199], 200);
    assert!(out_desc.col(COL_SPATIAL_CONTAIN_COUNTS).iter().all(|&c| c == 1));
}

#[test]
fn indexed_colours_and_textures_use_their_own_targets() {
    // (#13169) Indexed colour maps read MappedTo at slot 0, while indexed texture maps (including triangle/polygonal subtypes) read MappedTo at slot 1.
    let ifc_tex = "DATA;\n\
        #710=IFCINDEXEDCOLOURMAP(#700,$,#10,(1));\n\
        #711=IFCINDEXEDTEXTUREMAP((#11),#701,#21);\n\
        #712=IFCINDEXEDTRIANGLETEXTUREMAP((#12),#702,#22,((1,2,3)));\n\
        #713=IFCINDEXEDPOLYGONALTEXTUREMAP((#13),#703,#23,(#33));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_tex = UnboundedStreamScanner::new(false);
    let out_tex = s_tex.process_chunk_internal(ifc_tex.as_bytes(), 0, true);
    let style_pairs: Vec<(u32, u32)> = out_tex.col(COL_STYLE_KEYS).iter().copied().zip(out_tex.col(COL_STYLE_VALS).iter().copied()).collect();
    assert_eq!(style_pairs, vec![(700, 710), (701, 711), (702, 712), (703, 713)]);
}

#[test]
fn spatial_node_cap_reports_each_omission() {
    // (#13169) Valid spatial nodes past MAX_SPATIAL_NODES (16,384) must increment truncated_record_count instead of dropping silently.
    let mut many_storeys = String::from("DATA;\n");
    for i in 1..=16_386u32 {
        many_storeys.push_str(&format!("#{i}=IFCBUILDINGSTOREY('0123456789abcdefghijkl',$,'S',$,$,$,$,$,.ELEMENT.,0.);\n"));
    }
    many_storeys.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let mut s_cap = UnboundedStreamScanner::new(false);
    let out_cap = s_cap.process_chunk_internal(many_storeys.as_bytes(), 0, true);
    assert_eq!(out_cap.col(COL_SPATIAL_NODE_IDS).len(), 16_384);
    assert_eq!(out_cap.truncated_record_count, 2, "two spatial nodes omitted past MAX_SPATIAL_NODES must report truncation");
}

#[test]
fn representation_list_caps_report_truncation() {
    // (#13169) IfcShapeRepresentation with >64 items (65th is IfcMappedItem) and IfcProductDefinitionShape with >32 reps must increment truncated_record_count.
    let items_65 = (100..165u32).map(|n| format!("#{n}")).collect::<Vec<_>>().join(",");
    let reps_33 = (200..233u32).map(|n| format!("#{n}")).collect::<Vec<_>>().join(",");
    let ifc_rep_cap = format!(
        "DATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #3=IFCLOCALPLACEMENT($,#2);\n\
         #20=IFCREPRESENTATIONMAP(#2,#21);\n\
         #164=IFCMAPPEDITEM(#20,#25);\n\
         #300=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',({items_65}));\n\
         #301=IFCPRODUCTDEFINITIONSHAPE($,$,({reps_33}));\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut s_rep = UnboundedStreamScanner::new(false);
    let out_rep = s_rep.process_chunk_internal(ifc_rep_cap.as_bytes(), 0, true);
    assert_eq!(out_rep.truncated_record_count, 2, "capped IfcShapeRepresentation (>64) and IfcProductDefinitionShape (>32) must report truncation");
}

#[test]
fn world_coordinates_outside_f32_remain_unresolved() {
    // (#13169) Placements whose world coordinates overflow f32 (single-hop 1e39 or multi-hop 2e38+2e38) must mark prodUnresolvedParent nonzero and emit finite [0, 0, 0].
    let ifc_f32_overflow = "DATA;\n\
        #1=IFCCARTESIANPOINT((1e39,0.,0.));\n\
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
        #3=IFCLOCALPLACEMENT($,#2);\n\
        #10=IFCWALL('0123456789abcdefghijkl',$,'HugeSingle',$,$,#3,#99,$);\n\
        #11=IFCCARTESIANPOINT((2e38,0.,0.));\n\
        #12=IFCAXIS2PLACEMENT3D(#11,$,$);\n\
        #13=IFCLOCALPLACEMENT($,#12);\n\
        #14=IFCLOCALPLACEMENT(#13,#12);\n\
        #20=IFCWALL('0123456789abcdefghijkm',$,'HugeComposed',$,$,#14,#99,$);\n\
        #21=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #22=IFCDIRECTION((1e308,1e308,0.));\n\
        #23=IFCAXIS2PLACEMENT3D(#21,#22,$);\n\
        #24=IFCLOCALPLACEMENT($,#23);\n\
        #30=IFCWALL('0123456789abcdefghijkn',$,'HugeDir',$,$,#24,#99,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_ovf = UnboundedStreamScanner::new(false);
    let out_ovf = s_ovf.process_chunk_internal(ifc_f32_overflow.as_bytes(), 0, true);
    assert_eq!(out_ovf.col(COL_PROD_IDS), &[10, 20, 30]);
    assert_eq!(out_ovf.col(COL_PROD_UNRESOLVED_PARENT)[0], 3, "1e39 f32 overflow must mark placement unresolved");
    assert_eq!(out_ovf.col(COL_PROD_UNRESOLVED_PARENT)[1], 14, "multi-hop 2e38+2e38 f32 overflow must mark placement unresolved");
    assert_eq!(&out_ovf.prod_world_xyz[0..6], &[0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
    assert!(out_ovf.prod_world_xyz.iter().all(|v| v.is_finite()), "prod_world_xyz must never contain Infinity or NaN");
    assert!(out_ovf.shared_place_mats.iter().all(|v| v.is_finite()), "shared_place_mats must never contain Infinity or NaN");
}

// #13169 r4898530939: the budget applies to retained allocations, including dropped names.
#[test]
fn clipped_spatial_names_retain_only_the_budgeted_prefix() {
    let name = "N".repeat(2048);
    let mut src = String::new();
    for i in 1..=2049 {
        src.push_str(&format!("#{i}=IFCBUILDINGSTOREY($,$,'{name}',$,$,$,$,$,.ELEMENT.,0.);"));
    }
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.truncated_record_count, 2049);
    let names = &out.spatial_node_names;
    assert_eq!(names.len(), 2049);
    assert!(names[..2048].iter().all(|s| s == &name[..256]));
    assert_eq!(names[2048].capacity(), 0);
    assert!(names.iter().map(String::capacity).sum::<usize>() <= 512 * 1024);
}

#[test]
fn spatial_name_budget_reports_dropped_names() {
    // (#13169) Spatial names dropped past MAX_SPATIAL_NAME_BYTES (512 KiB) must increment truncated_record_count.
    let long_256 = "N".repeat(256);
    let mut name_cap_ifc = String::from("DATA;\n");
    for i in 1..=2_049u32 {
        name_cap_ifc.push_str(&format!(
            "#{i}=IFCBUILDINGSTOREY('0123456789abcdefghijkl',$,'{long_256}',$,$,$,$,$,.ELEMENT.,0.);\n"
        ));
    }
    name_cap_ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let mut s_names = UnboundedStreamScanner::new(false);
    let out_names = s_names.process_chunk_internal(name_cap_ifc.as_bytes(), 0, true);
    assert_eq!(out_names.col(COL_SPATIAL_NODE_IDS).len(), 2_049);
    assert_eq!(out_names.spatial_node_names[2_048], "");
    assert_eq!(out_names.truncated_record_count, 1, "spatial node whose name exceeds 512 KiB budget must report truncation");
}

fn scanner_with_full_shared_table() -> UnboundedStreamScanner {
    let mut scanner = UnboundedStreamScanner::new(true);
    let ids: Vec<u32> = (1..=65_536).collect();
    scanner.seed_shared_placements(&ids, &vec![0; ids.len()], &vec![0.; ids.len() * 12]);
    scanner
}

// #13169 r4898786846: a new definition can lose a promotion of its own.
// The previous omission must still schedule a non-root replacement for retry.
#[test]
fn replacement_placement_reports_its_own_omission() {
    let mut scanner = scanner_with_full_shared_table();
    let clipped = format!(
        "#71001=IFCCARTESIANPOINT((1.,2.,3.));#71002=IFCAXIS2PLACEMENT3D(#71001,$,$);\
         #71003=IFCLOCALPLACEMENT($,#71002){};", " ".repeat(17_000)
    );
    let mut offset = 0;
    for definition in [
        clipped.as_str(),
        "#71003=IFCLOCALPLACEMENT($,#71002);",
        "#71003=IFCLOCALPLACEMENT(#1,#71002);",
    ] {
        let out = scanner.process_chunk_internal(definition.as_bytes(), offset, false);
        assert_eq!(out.truncated_record_count, 1, "definition at {offset}");
        assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
        offset += definition.len() as u64;
    }
    assert_eq!(scanner.process_chunk_internal(&[], offset, true).truncated_record_count, 0);
}

// #13169 r4898786846: discovering a second child or a spatial reference
// retries the original definition without resetting its omission history.
#[test]
fn unchanged_placement_retries_do_not_repeat_an_omission() {
    let mut scanner = scanner_with_full_shared_table();
    let root = b"#71001=IFCCARTESIANPOINT((1.,2.,3.));#71002=IFCAXIS2PLACEMENT3D(#71001,$,$);\
                 #71003=IFCLOCALPLACEMENT($,#71002);";
    let first = scanner.process_chunk_internal(root, 0, false);
    assert_eq!(first.truncated_record_count, 1);
    let mut offset = root.len() as u64;
    for (refs, visits) in [
        ("#71004=IFCLOCALPLACEMENT(#71003,#71002);#71005=IFCLOCALPLACEMENT(#71003,#71002);", 3),
        ("#71006=IFCBUILDINGSTOREY($,$,'Level',$,$,#71003,$,$,.ELEMENT.,0.);", 1),
    ] {
        let before = scanner.inner.promotion_visits;
        let out = scanner.process_chunk_internal(refs.as_bytes(), offset, false);
        assert_eq!(scanner.inner.promotion_visits - before, visits);
        assert_eq!(out.truncated_record_count, 0);
        assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
        offset += refs.len() as u64;
    }
    assert_eq!(scanner.process_chunk_internal(&[], offset, true).truncated_record_count, 0);
}

// #13169 r4898530937: the capture loss belongs to this placement definition.
// Preserve it across a forward retry and clear it on a clean replacement.
#[test]
fn clipped_placement_counts_once_when_promotion_is_refused() {
    let mut scanner = scanner_with_full_shared_table();
    let padding = " ".repeat(17_000);
    let first = format!(
        "#71001=IFCCARTESIANPOINT((1.,2.,3.));#71002=IFCAXIS2PLACEMENT3D(#71001,$,$);\
         #71003=IFCLOCALPLACEMENT($,#71002){padding};"
    );
    let out = scanner.process_chunk_internal(first.as_bytes(), 0, false);
    assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
    assert_eq!(out.truncated_record_count, 1);
    let mut offset = first.len() as u64;
    for (src, losses) in [
        (format!("#71004=IFCLOCALPLACEMENT($,#71005){padding};"), 1),
        ("#71005=IFCAXIS2PLACEMENT3D(#71001,$,$);".to_owned(), 0),
        (format!("#71006=IFCLOCALPLACEMENT($,#71007){padding};"), 1),
        ("#71006=IFCLOCALPLACEMENT($,#71002);".to_owned(), 1),
    ] {
        let out = scanner.process_chunk_internal(src.as_bytes(), offset, false);
        assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
        assert_eq!(out.truncated_record_count, losses);
        offset += src.len() as u64;
    }
    assert_eq!(scanner.process_chunk_internal(&[], offset, true).truncated_record_count, 0);
}

// #13169 r4899964694: #10 is a defined, resolvable non-root. Only the
// site requests its promotion. Unrelated roots stay pending on missing #50.
fn spatial_placement_queue(clipped: bool, pending: u32) -> (UnboundedStreamScanner, u64) {
    let padding = if clipped { " ".repeat(17_000) } else { String::new() };
    let mut src = format!(
        "#1=IFCCARTESIANPOINT((7.,8.,9.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
         #10=IFCLOCALPLACEMENT(#9,#2){padding};"
    );
    for id in 20_000..20_000 + pending {
        src.push_str(&format!("#{id}=IFCLOCALPLACEMENT($,#50);"));
    }
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    assert_eq!(out.truncated_record_count, u32::from(clipped));
    assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
    (scanner, src.len() as u64)
}

// #13169 r4899964694: the site and the refused placement are distinct.
#[test]
fn shortened_site_and_refused_placement_count_separately() {
    let (mut scanner, offset) = spatial_placement_queue(false, 16_384);
    let site = format!("#31=IFCSITE($,$,'{}',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);", "N".repeat(257));
    let out = scanner.process_chunk_internal(site.as_bytes(), offset, false);
    assert_eq!(out.spatial_node_names, ["N".repeat(256)]);
    assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
    assert_eq!(out.truncated_record_count, 2);
    let again = b"#32=IFCSITE($,$,'Next',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);";
    let out = scanner.process_chunk_internal(again, offset + site.len() as u64, true);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[32]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899964694: a clean site cannot charge a clipped placement again.
#[test]
fn clean_sites_do_not_recount_a_clipped_placement() {
    let (mut scanner, offset) = spatial_placement_queue(true, 16_384);
    let sites = b"#31=IFCSITE($,$,'First',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);\
                  #32=IFCSITE($,$,'Next',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);";
    let out = scanner.process_chunk_internal(sites, offset, true);
    assert_eq!(out.col(COL_SPATIAL_NODE_IDS), &[31, 32]);
    assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899964694: a placement loss cannot mark the site's own
// Representation loss as counted. Name and Representation share one charge.
#[test]
fn placement_refusal_does_not_mask_site_representation_loss() {
    let (mut scanner, offset) = spatial_placement_queue(false, 16_384);
    let first = b"#31=IFCSITE($,$,'First',$,$,#10,$X,$,.ELEMENT.,$,$,$,$,$);";
    let out = scanner.process_chunk_internal(first, offset, false);
    assert!(out.col(COL_PROD_IDS).is_empty());
    assert_eq!(out.truncated_record_count, 2);
    let next = format!("#32=IFCSITE($,$,'{}',$,$,#10,$X,$,.ELEMENT.,$,$,$,$,$);", "N".repeat(257));
    let out = scanner.process_chunk_internal(next.as_bytes(), offset + first.len() as u64, true);
    assert_eq!(out.spatial_node_names, ["N".repeat(256)]);
    assert_eq!(out.truncated_record_count, 1);
}

// #13169 r4899964694: with a slot left, the site alone incurs a loss.
#[test]
fn shortened_site_promotes_placement_in_last_available_slot() {
    let (mut scanner, offset) = spatial_placement_queue(false, 16_383);
    let site = format!("#31=IFCSITE($,$,'{}',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);", "N".repeat(257));
    let out = scanner.process_chunk_internal(site.as_bytes(), offset, true);
    assert_eq!(out.spatial_node_names, ["N".repeat(256)]);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(out.truncated_record_count, 1);
}

// #13169 r4898530937: compaction must preserve the counted flag on the
// pending pair. Losing its axis later still counts the unclipped invalidated
// shared peer once without double-counting the clipped peer.
#[test]
fn pending_placement_loss_survives_compaction() {
    let seed = b"#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
                 #10=IFCLOCALPLACEMENT($,#2);#11=IFCLOCALPLACEMENT($,#2);";
    let mut scanner = UnboundedStreamScanner::new(true);
    let published = scanner.process_chunk_internal(seed, 0, false);
    assert_eq!(published.col(COL_SHARED_PLACE_IDS), &[10, 11]);
    assert_eq!(published.truncated_record_count, 0);
    let mut src = format!(
        "#10=IFCLOCALPLACEMENT($,#20){};#11=IFCLOCALPLACEMENT($,#20);\
         #20=IFCAXIS2PLACEMENT3D(#21,$,$);",
        " ".repeat(17_000)
    );
    for id in 100..16_485 {
        src.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#10,#20);"));
    }
    let first = scanner.process_chunk_internal(src.as_bytes(), seed.len() as u64, false);
    assert_eq!(first.truncated_record_count, 1);
    let mut axes = String::new();
    for id in 20_000..36_384 {
        axes.push_str(&format!("#{id}=IFCAXIS2PLACEMENT3D(#21,$,$);"));
    }
    let next = scanner.process_chunk_internal(axes.as_bytes(), (seed.len() + src.len()) as u64, false);
    assert_eq!(next.truncated_record_count, 0);
    assert_eq!(scanner.scratch_slot_counts().1, 2);
    let end = scanner.process_chunk_internal(&[], (seed.len() + src.len() + axes.len()) as u64, true);
    assert_eq!(end.truncated_record_count, 1);
}

// #13169 r4898530937: #10 promotes before any queue pressure. Its local
// pair can be evicted independently of the already published matrix.
fn promoted_root(clipped: bool, compact: bool) -> (UnboundedStreamScanner, u64) {
    let padding = if clipped { " ".repeat(17_000) } else { String::new() };
    let src = format!(
        "#21=IFCCARTESIANPOINT((1.,2.,3.));#20=IFCAXIS2PLACEMENT3D(#21,$,$);\
         #10=IFCLOCALPLACEMENT($,#20){padding};"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    assert_eq!(first.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(first.truncated_record_count, u32::from(clipped));
    let mut offset = src.len() as u64;
    if compact {
        let mut children = String::new();
        for id in 100..16_484 {
            children.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#10,#20);"));
        }
        let out = scanner.process_chunk_internal(children.as_bytes(), offset, false);
        assert_eq!(out.truncated_record_count, 0);
        offset += children.len() as u64;
        scanner.process_chunk_internal(&[], offset, false);
        assert_eq!(scanner.scratch_slot_counts().1, 0);
    }
    (scanner, offset)
}

fn replace_point_at_pending_limit() -> String {
    let mut src = String::new();
    for id in 20_000..36_384 {
        src.push_str(&format!("#{id}=IFCLOCALPLACEMENT($,#50);"));
    }
    src.push_str("#21=IFCCARTESIANPOINT((7.,8.,9.));");
    src.push_str(DIRECT_SHAPE);
    src.push_str("#70=IFCWALL($,$,$,$,$,#10,#99,$);");
    src
}

// #13169 r4898530937: a full retry queue refuses the invalidated matrix.
// Only an unclipped definition incurs its first loss at this point.
#[test]
fn promoted_root_counts_once_on_invalidation_at_pending_limit() {
    let src = replace_point_at_pending_limit();
    for compact in [false, true] {
        for clipped in [false, true] {
            let (mut scanner, offset) = promoted_root(clipped, compact);
            let out = scanner.process_chunk_internal(src.as_bytes(), offset, true);
            assert_eq!(out.truncated_record_count, u32::from(!clipped));
            assert!(out.col(COL_SHARED_PLACE_IDS).is_empty());
            assert_eq!(out.col(COL_PROD_UNRESOLVED_PARENT), &[if compact { 10 } else { 0 }]);
            if !compact { assert_eq!(out.prod_world_xyz, [7., 8., 9.]); }
        }
    }
}

// #13169 r4898530937: a successful retry rebuilds the evicted pair.
// The next invalidation must still use the original definition's loss flag.
#[test]
fn restored_pair_preserves_the_promoted_root_loss() {
    let src = replace_point_at_pending_limit();
    for clipped in [false, true] {
        let (mut scanner, offset) = promoted_root(clipped, true);
        let retry = b"#21=IFCCARTESIANPOINT((4.,5.,6.));";
        let out = scanner.process_chunk_internal(retry, offset, false);
        assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10]);
        assert_eq!(out.shared_place_mats[3], 4.);
        assert_eq!(out.truncated_record_count, 0);
        assert_eq!(scanner.scratch_slot_counts().1, 1);
        let end = scanner.process_chunk_internal(src.as_bytes(), offset + retry.len() as u64, true);
        assert_eq!(end.truncated_record_count, u32::from(!clipped));
        assert_eq!(end.prod_world_xyz, [7., 8., 9.]);
    }
}

// #13169 r4898530937: a new definition starts clean. A seed also detaches
// the old point, so replacing it cannot invalidate the seeded matrix.
#[test]
fn replacing_a_clipped_promotion_resets_its_loss_history() {
    let src = replace_point_at_pending_limit();
    let (mut scanner, offset) = promoted_root(true, false);
    let replacement = b"#10=IFCLOCALPLACEMENT($,#20);";
    let out = scanner.process_chunk_internal(replacement, offset, false);
    assert_eq!(out.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(out.truncated_record_count, 0);
    let end = scanner.process_chunk_internal(src.as_bytes(), offset + replacement.len() as u64, true);
    assert_eq!(end.truncated_record_count, 1);

    let (mut scanner, offset) = promoted_root(true, true);
    scanner.seed_shared_placements(&[10], &[0], &[1., 0., 0., 10., 0., 1., 0., 0., 0., 0., 1., 0.]);
    let end = scanner.process_chunk_internal(src.as_bytes(), offset, true);
    assert_eq!(end.truncated_record_count, 0);
    assert_eq!(end.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
    assert_eq!(end.prod_world_xyz, [10., 0., 0.]);
}

#[test]
fn shared_placement_capacity_allows_updates_and_deduplicates_losses() {
    // (#13169) At 65,536 seeded placements, reseeding an existing ID must update its matrix in place
    //     with truncated_record_count == 0, while seeding a new ID past capacity increments truncated_record_count.
    let mut s_seed = UnboundedStreamScanner::new(true);
    let ids: Vec<u32> = (1..=65_536u32).collect();
    let parents = vec![0u32; 65_536];
    let mut mats = vec![0.0f64; 65_536 * 12];
    for i in 0..65_536 {
        mats[i * 12] = 1.0;
        mats[i * 12 + 5] = 1.0;
        mats[i * 12 + 10] = 1.0;
        mats[i * 12 + 3] = 10.0;
    }
    s_seed.seed_shared_placements(&ids, &parents, &mats);
    let updated_mat = [1.0, 0.0, 0.0, 42.5, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    s_seed.seed_shared_placements(&[1], &[0], &updated_mat);
    let out_reseed = s_seed.process_chunk_internal(
        format!("{DIRECT_SHAPE}#90000=IFCWALL('0123456789abcdefghijkl',$,'Reseeded',$,$,#1,#99,$);\n").as_bytes(),
        0,
        false,
    );
    assert_eq!(out_reseed.truncated_record_count, 0, "updating an existing seeded placement at capacity must not report truncation");
    assert_eq!(out_reseed.prod_world_xyz, vec![42.5, 0.0, 0.0], "reseeding an existing ID at capacity must update its transform");

    s_seed.seed_shared_placements(&[70_000], &[0], &updated_mat);
    let out_overflow_seed = s_seed.process_chunk_internal(b"ENDSEC;\n", 100, true);
    assert_eq!(out_overflow_seed.truncated_record_count, 1, "seeding a brand-new ID past MAX_SHARED_PLACEMENTS must report truncation");

    // (#13169) An omitted root placement with two child placements must be counted ONCE
    //     (not twice in the same chunk and not recounted on an empty finish()).
    let mut s_dedup = UnboundedStreamScanner::new(true);
    s_dedup.seed_shared_placements(&ids, &parents, &mats);
    let root_with_children = "\
        #71001=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #71002=IFCAXIS2PLACEMENT3D(#71001,$,$);\n\
        #71003=IFCLOCALPLACEMENT($,#71002);\n\
        #71004=IFCLOCALPLACEMENT(#71003,#71002);\n\
        #71005=IFCLOCALPLACEMENT(#71003,#71002);\n";
    let out_c1 = s_dedup.process_chunk_internal(root_with_children.as_bytes(), 0, false);
    assert_eq!(out_c1.truncated_record_count, 1, "root placement with two children must count once, not twice");
    let out_fin = s_dedup.process_chunk_internal(b"", root_with_children.len() as u64, true);
    assert_eq!(out_fin.truncated_record_count, 0, "empty finish() must not recount an already-reported omitted placement");
}

#[test]
fn quoted_and_commented_references_do_not_select_maps() {
    // (#13169) parse_ref_list_at must ignore #id tokens inside STEP /* ... */ comments and '...' strings.
    let comment_ref_ifc = "DATA;\n\
        #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
        #3=IFCLOCALPLACEMENT($,#2);\n\
        #500=IFCREPRESENTATIONMAP(#2,#501);\n\
        #600=IFCREPRESENTATIONMAP(#2,#601);\n\
        #42=IFCMAPPEDITEM(#500,#2);\n\
        #22=IFCMAPPEDITEM(#600,#2);\n\
        #300=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(/* #42 */ '#42', #22));\n\
        #301=IFCPRODUCTDEFINITIONSHAPE($,$,(/* #999 */ #300));\n\
        #400=IFCWALL('0123456789abcdefghijkl',$,'MappedWall',$,$,#3,#301,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_cm = UnboundedStreamScanner::new(false);
    let out_cm = s_cm.process_chunk_internal(comment_ref_ifc.as_bytes(), 0, true);
    assert_eq!(out_cm.col(COL_PROD_IDS), &[400]);
    assert_eq!(out_cm.col(COL_PROD_REP_MAP_IDS), &[600], "commented/quoted #42 must not shadow real mapped item #22 (#600)");
}

#[test]
fn forward_placement_promotes_when_its_inputs_arrive() {
    // (#13169) Forward-referenced root placement across chunk boundary must promote when axis/point arrive,
    //     and unchanged chunks afterwards must still resolve products without re-emitting shared placements.
    let mut s_fwd = UnboundedStreamScanner::new(true);
    let c1 = b"#10=IFCLOCALPLACEMENT($,#20);\n";
    let o1 = s_fwd.process_chunk_internal(c1, 0, false);
    assert!(o1.col(COL_SHARED_PLACE_IDS).is_empty(), "axis #20 not yet defined in chunk 1");
    let c2 = b"#20=IFCAXIS2PLACEMENT3D(#21,$,$);\n#21=IFCCARTESIANPOINT((7.,8.,9.));\n";
    let o2 = s_fwd.process_chunk_internal(c2, c1.len() as u64, false);
    assert_eq!(o2.col(COL_SHARED_PLACE_IDS), &[10], "forward-referenced root placement #10 must promote in chunk 2");
    assert_eq!((o2.shared_place_mats[3], o2.shared_place_mats[7], o2.shared_place_mats[11]), (7.0, 8.0, 9.0));
    let c3 = b"#30=IFCWALL('0123456789abcdefghijkl',$,'W',$,$,#10,#99,$);\n";
    let o3 = s_fwd.process_chunk_internal(c3, (c1.len() + c2.len()) as u64, true);
    assert!(o3.col(COL_SHARED_PLACE_IDS).is_empty(), "unchanged chunk 3 must not re-emit already-promoted #10");
    assert_eq!(o3.prod_world_xyz, vec![7.0, 8.0, 9.0]);
}

#[test]
fn doubled_quote_over_the_capture_limit_ends_the_prefix() {
    // (#13169) Once a doubled apostrophe '' does not fit the 2,048-byte string buffer, stop capturing
    //     subsequent bytes (no skipped-quote splice) while keeping later attributes readable.
    let mut s_str = UnboundedStreamScanner::new(true);
    let mut name_payload = String::from("\\PA\\").repeat(511); // 2,044 bytes
    name_payload.push_str("abc''Z"); // 2,047 bytes before '', so '' cannot fit; Z must NOT be appended
    let storey_rec = format!(
        "#5=IFCBUILDINGSTOREY('0123456789abcdefghijkl',$,'{name_payload}',$,$,$,$,$,.ELEMENT.,12.5);\n"
    );
    let o_str = s_str.process_chunk_internal(storey_rec.as_bytes(), 0, true);
    assert_eq!(o_str.spatial_node_names.len(), 1);
    assert!(!o_str.spatial_node_names[0].ends_with('Z'), "trailing byte after dropped '' must not be spliced in");
    assert_eq!(o_str.spatial_node_names[0], "abc", "511 \\PA\\ directives + abc must decode to prefix 'abc'");
    assert_eq!(o_str.spatial_node_elevations[0], 12.5, "elevation after truncated string must still parse");
}

#[test]
fn leading_zeros_preserve_reference_identity() {
    // (#13169) Leading-zero express IDs (#00000000001) resolve identically in definitions,
    //     attribute refs, and streamed relationship refs; #0 and >u32::MAX remain rejected.
    let lz_ifc = "DATA;\n\
        #00000000001=IFCCARTESIANPOINT((3.,4.,5.));\n\
        #00000000002=IFCAXIS2PLACEMENT3D(#00000000001,$,$);\n\
        #00000000003=IFCLOCALPLACEMENT($,#00000000002);\n\
        #00000000004=IFCWALL('0123456789abcdefghijkl',$,'LZ',$,$,#00000000003,#99,$);\n\
        #10=IFCRELAGGREGATES('0123456789abcdefghijk1',$,$,$,#00000000003,(#00000000004,#0,#4294967296));\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_lz = UnboundedStreamScanner::new(false);
    let o_lz = s_lz.process_chunk_internal(lz_ifc.as_bytes(), 0, true);
    assert_eq!(o_lz.col(COL_PROD_IDS), &[4]);
    assert_eq!(o_lz.col(COL_PROD_UNRESOLVED_PARENT), &[0]);
    assert_eq!(o_lz.prod_world_xyz, vec![3.0, 4.0, 5.0]);
    assert_eq!(o_lz.col(COL_AGG_PARENTS), &[3]);
    assert_eq!(o_lz.col(COL_AGG_CHILDREN), &[4], "leading-zero #00000000004 accepted while #0 and >u32::MAX skipped");
}

#[test]
fn coordinate_reader_distinguishes_large_integers_from_reals() {
    // (#13169) Canonical STEP numeric admission: STEP INTEGER > i64::MAX is rejected while finite REAL 1e19 is admitted.
    let num_ifc = "DATA;\n\
        #1=IFCCARTESIANPOINT((10000000000000000000,0,0));\n\
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
        #3=IFCLOCALPLACEMENT($,#2);\n\
        #4=IFCWALL('0123456789abcdefghijkl',$,'BigInt',$,$,#3,#99,$);\n\
        #5=IFCCARTESIANPOINT((1e19,0.,0.));\n\
        #6=IFCAXIS2PLACEMENT3D(#5,$,$);\n\
        #7=IFCLOCALPLACEMENT($,#6);\n\
        #8=IFCWALL('0123456789abcdefghijk2',$,'Real1e19',$,$,#7,#99,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_num = UnboundedStreamScanner::new(false);
    let o_num = s_num.process_chunk_internal(num_ifc.as_bytes(), 0, true);
    assert_eq!(o_num.col(COL_PROD_IDS), &[4, 8]);
    assert_eq!(o_num.col(COL_PROD_UNRESOLVED_PARENT), &[3, 0], "out-of-i64 integer refused; finite STEP real 1e19 admitted");
    assert_eq!(o_num.prod_world_xyz[3], 1e19f32);
}

// #13169 r4899171364: the point-only Body is admitted but cannot draw.
// Store legacy items at offset zero to exercise the zero role tag too.
const BODY_ROLES: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
    #3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);\
    #4=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\
    #40=IFCMAPPEDITEM(#600,#4);#41=IFCMAPPEDITEM(#500,#4);\
    #101=IFCSHAPEREPRESENTATION(#3,$,$,(#40));\
    #102=IFCSHAPEREPRESENTATION(#3,'Body-FallBack','MappedRepresentation',(#41));\
    #100=IFCSHAPEREPRESENTATION(#3,'Body','Body',(#1));\
    #103=IFCSHAPEREPRESENTATION(#3,'Body','Point',(#1));";

#[test]
fn admitted_primary_suppresses_legacy_before_testing_drawability() {
    for (shapes, expected) in [
        ("#100,#101,#102", 500), ("#101,#102,#100", 500),
        ("#102,#101,#100", 500), ("#100,#102,#101", 500),
        ("#101,#100", 0),
    ] {
        let src = format!("{BODY_ROLES}#200=IFCPRODUCTDEFINITIONSHAPE($,$,({shapes}));");
        let mut scanner = UnboundedStreamScanner::new(true);
        let first = scanner.process_chunk_internal(src.as_bytes(), 0, false);
        assert_eq!(first.truncated_record_count, 0);
        let out = scanner.process_chunk_internal(b"#300=IFCWALL($,$,$,$,$,$,#200,$);", src.len() as u64, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[expected], "{shapes}");
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169 r4899431230: use the same solid with and without a direct type.
// Resolve each wall in a later push so the list metadata has to survive.
fn check_body_hints(cases: &[(&str, u32, u32)]) {
    let defs = format!(
        "{BODY_ROLES}#5=IFCEXTRUDEDAREASOLID(#6,#2,#7,1.);\
         #104=IFCSHAPEREPRESENTATION(#3,$,$,(#5));\
         #105=IFCSHAPEREPRESENTATION(#3,$,'SweptSolid',(#5));\
         #106=IFCSHAPEREPRESENTATION(#3,'Body','MappedRepresentation',(#40));\
         #107=IFCSHAPEREPRESENTATION(#3,$,$,(#1));\
         #108=IFCSHAPEREPRESENTATION(#3,$,$,(#999));\
         #109=IFCSHAPEREPRESENTATION(#3,'Body-FallBack','MappedRepresentation',(#999));\
         #110=IFCSHAPEREPRESENTATION(#3,$,$,(#5,#999,#40));\
         #111=IFCSHAPEREPRESENTATION(#3,'Body-FallBack','SweptSolid',(#1));\
         #112=IFCSHAPEREPRESENTATION(#3,$,'{}SweptSolid',(#5));",
        " ".repeat(2048)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(defs.as_bytes(), 0, false);
    assert_eq!(first.truncated_record_count, 1); // #112 only
    let mut offset = defs.len() as u64;
    for &(shapes, map, uncertain) in cases {
        let src = format!("#200=IFCPRODUCTDEFINITIONSHAPE($,$,({shapes}));#300=IFCWALL($,$,$,$,$,$,#200,$);");
        let out = scanner.process_chunk_internal(src.as_bytes(), offset, false);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[map], "{shapes}");
        assert_eq!(out.truncated_record_count, 0, "{shapes}");
        assert_eq!(
            scanner.inner.resolve_rep_map_id(200, false),
            (uncertain == 0).then_some(map),
            "{shapes}"
        );
        offset += src.len() as u64;
    }
}

// #13169 r4899431230: zero is a winning hint in document order.
#[test]
fn untyped_solid_locks_a_zero_hint_in_document_order() {
    check_body_hints(&[("#104,#102", 0, 0), ("#102,#104", 500, 0), ("#110", 0, 0)]);
}

// #13169 r4899431230: Tiers::indices excludes mapped peers before drawing.
#[test]
fn direct_type_filters_mapped_peers_even_when_mapped_comes_first() {
    check_body_hints(&[
        ("#102,#105", 0, 0), ("#105,#102", 0, 0), ("#102,#111", 0, 0),
        ("#109,#105", 0, 0), ("#101,#105", 600, 0),
    ]);
}

// #13169 r4899431230: only an earlier unknown, a stronger candidate or
// a possible type exclusion can change the first drawable selection.
#[test]
fn zero_hint_only_counts_relevant_unknowns() {
    check_body_hints(&[
        ("#104,#108", 0, 0), ("#108,#104", 0, 1), ("#104,#999", 0, 1),
        ("#102,#112", 0, 1), ("#104,#112", 0, 0), ("#102,#112,#100", 500, 0),
    ]);
}

// #13169 r4899431230: primary and non-drawable controls.
#[test]
fn stronger_bodies_and_known_non_drawables_preserve_hint_order() {
    check_body_hints(&[
        ("#104,#106", 600, 0), ("#106,#104", 600, 0), ("#107,#102", 500, 0),
        ("#105,#102,#100", 500, 0), ("#100,#106", 600, 0), ("#102,#108", 500, 0),
    ]);
}

// #13169 r4899453378: #101 is the known 3D legacy map #600. Only an
// admitted #120 can displace it with the primary map #500.
const CONTEXT_BODY: &str = "#120=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#41));\
    #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#120));\
    #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#120,#101));";

#[test]
fn planar_bodies_do_not_suppress_three_dimensional_legacy_shapes() {
    for context in [
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,' pLaN ',3,1.E-5,#2,$);",
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',2,1.E400,#2,$);",
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',2.,1.E-5,#2,$);",
        "#10=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Plan',*,*,*,*,#3,$,.PLAN_VIEW.,$);",
        "#10=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#11,$,.MODEL_VIEW.,$);\
         #11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',2,1.E-5,#2,$);",
    ] {
        let src = format!("{BODY_ROLES}{CONTEXT_BODY}{context}\
            #300=IFCWALL($,$,$,$,$,$,#200,$);#301=IFCWALL($,$,$,$,$,$,#201,$);");
        let mut scanner = UnboundedStreamScanner::new(true);
        let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[600, 600], "{context}");
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169 r4899453378: late contexts and parent changes affect future
// products only. Multiple unknowns cost one loss on the affected product.
#[test]
fn forward_contexts_resolve_without_replaying_products() {
    let defs = format!("{BODY_ROLES}{CONTEXT_BODY}\
        #121=IFCSHAPEREPRESENTATION(#12,'Body','MappedRepresentation',(#41));\
        #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#120,#121,#101));\
        #300=IFCWALL($,$,$,$,$,$,#202,$);");
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(defs.as_bytes(), 0, false);
    assert_eq!(first.col(COL_PROD_IDS), &[300]);
    assert_eq!(first.col(COL_PROD_REP_MAP_IDS), &[0]);
    assert_eq!(first.truncated_record_count, 0);
    let mut offset = defs.len() as u64;
    for (i, (context, map, _loss)) in [
        ("#10=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#11,$,.MODEL_VIEW.,$);", 0, 1),
        ("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);", 500, 0),
        ("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,1.E-5,#2,$);", 600, 0),
        ("#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);", 500, 0),
        ("#120=IFCSHAPEREPRESENTATION(#11,'Body','MappedRepresentation',(#41));", 600, 0),
        ("#120=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#41));", 500, 0),
    ].into_iter().enumerate() {
        for byte in context.as_bytes() {
            let out = scanner.process_chunk_internal(std::slice::from_ref(byte), offset, false);
            assert!(out.col(COL_PROD_IDS).is_empty());
            assert_eq!(out.truncated_record_count, 0);
            offset += 1;
        }
        let id = 301 + i as u32;
        let wall = format!("#{id}=IFCWALL($,$,$,$,$,$,#201,$);");
        let out = scanner.process_chunk_internal(wall.as_bytes(), offset, false);
        assert_eq!(out.col(COL_PROD_IDS), &[id]);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[map], "{context}");
        assert_eq!(out.truncated_record_count, 0);
        offset += wall.len() as u64;
    }
    let end = scanner.process_chunk_internal(&[], offset, true);
    assert!(end.col(COL_PROD_IDS).is_empty());
    assert_eq!(end.truncated_record_count, 0);
}

// #13169 review 6314386532: a clipped local label is uncertain, but a
// known planar parent independently excludes the primary map.
#[test]
fn clipped_subcontext_retains_its_parent_across_replacements() {
    let defs = format!("{BODY_ROLES}{CONTEXT_BODY}\
        #10=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','{}Model',*,*,*,*,#11,$,.MODEL_VIEW.,$);",
        " ".repeat(2048));
    for width in [1, defs.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let mut losses = 0;
        for (i, chunk) in defs.as_bytes().chunks(width).enumerate() {
            let out = scanner.process_chunk_internal(chunk, (i * width) as u64, false);
            losses += out.truncated_record_count;
        }
        assert_eq!(losses, 1, "the subcontext definition is clipped once");
        let mut offset = defs.len() as u64;
        for (i, (parent, map, _loss)) in [
            ("", 0, 1),
            ("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,$,#2,$);", 600, 0),
            ("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,#2,$);", 0, 1),
            ("#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',2,$,#2,$);", 600, 0),
        ].into_iter().enumerate() {
            let update = scanner.process_chunk_internal(parent.as_bytes(), offset, false);
            assert!(update.col(COL_PROD_IDS).is_empty());
            assert_eq!(update.truncated_record_count, 0);
            offset += parent.len() as u64;
            let id = 300 + i as u32;
            let wall = format!("#{id}=IFCWALL($,$,$,$,$,$,#200,$);");
            let out = scanner.process_chunk_internal(wall.as_bytes(), offset, false);
            assert_eq!(out.col(COL_PROD_IDS), &[id]);
            assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[map], "{parent}");
            assert_eq!(out.truncated_record_count, 0, "{parent}");
            offset += wall.len() as u64;
        }
    }
}

// #13169 review 6314386532: even malformed nested subcontexts stop at
// their immediate parent's local classification (ParentNoSub).
#[test]
fn subcontext_lookup_does_not_follow_a_grandparent() {
    let src = format!("{BODY_ROLES}{CONTEXT_BODY}\
        #10=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#11,$,.MODEL_VIEW.,$);\
        #11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#12,$,.MODEL_VIEW.,$);\
        #12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,$,#2,$);\
        #300=IFCWALL($,$,$,$,$,$,#200,$);");
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[500]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899453378: even an undrawable primary can exclude legacy
// geometry. A missing context makes that exclusion conditional.
#[test]
fn conditional_primary_can_change_legacy_admission_without_drawing() {
    let src = format!("{BODY_ROLES}\
        #120=IFCSHAPEREPRESENTATION(#10,'Body','Body',(#1));\
        #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#102,#120));\
        #300=IFCWALL($,$,$,$,$,$,#200,$);");
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899453378: an omitted context admits the Body. Neither a
// later same-tier candidate nor an unknown legacy context can displace it.
#[test]
fn omitted_context_and_irrelevant_unknowns_preserve_the_winner() {
    let src = format!("{BODY_ROLES}{CONTEXT_BODY}\
        #121=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#40));\
        #122=IFCSHAPEREPRESENTATION(#11,$,$,(#41));\
        #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#122,#121,#120));\
        #300=IFCWALL($,$,$,$,$,$,#202,$);");
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[600]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899453378: the bounded context table must still replace a
// previous definition when full. A refused new ID cannot imply admission.
#[test]
fn context_cap_reports_omissions_and_accepts_replacement() {
    let mut src = format!("{BODY_ROLES}{CONTEXT_BODY}#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,#2,$);");
    for id in 20_000..36_382 {
        src.push_str(&format!("#{id}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,#2,$);"));
    }
    src.push_str("#16393=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,$,#2,$);\
        #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',2,$,#2,$);\
        #121=IFCSHAPEREPRESENTATION(#16393,'Body','MappedRepresentation',(#41));\
        #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#121));");
    let mut scanner = UnboundedStreamScanner::new(true);
    let defs = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    assert_eq!(defs.truncated_record_count, 1);
    let walls = b"#300=IFCWALL($,$,$,$,$,$,#200,$);#301=IFCWALL($,$,$,$,$,$,#202,$);";
    let out = scanner.process_chunk_internal(walls, src.len() as u64, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[600, 0]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899171364: an excluded Body does not suppress a legacy shape.
// Without an admitted primary the first eligible map still wins.
#[test]
fn legacy_and_fallback_share_document_order_without_a_primary() {
    let src = format!(
        "{BODY_ROLES}#200=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#102));\
         #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#102,#101));\
         #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#103,#102));\
         #300=IFCWALL($,$,$,$,$,$,#200,$);#301=IFCWALL($,$,$,$,$,$,#201,$);\
         #302=IFCWALL($,$,$,$,$,$,#202,$);"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[600, 500, 600]);
    assert_eq!(out.truncated_record_count, 0);
}

// #13169 r4899171364: a missing shape or clipped identifier can conceal
// a primary. A known legacy shape with unknown items cannot displace it.
#[test]
fn primary_admission_preserves_only_relevant_map_uncertainty() {
    let defs = format!(
        "{BODY_ROLES}#104=IFCSHAPEREPRESENTATION(#3,'{}Body','MappedRepresentation',(#40));\
         #105=IFCSHAPEREPRESENTATION(#3,$,$,(#999));\
         #106=IFCSHAPEREPRESENTATION(#3,{}'Body','Body',(#1));\
         #107=IFCSHAPEREPRESENTATION(#3,$,'{}MappedRepresentation',(#40));",
        " ".repeat(2048), " ".repeat(17_000), " ".repeat(2048)
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let first = scanner.process_chunk_internal(defs.as_bytes(), 0, false);
    assert_eq!(first.truncated_record_count, 3);
    let mut offset = defs.len() as u64;
    for (shapes, map, _loss) in [
        ("#101,#102,#999", 0, 1), ("#101,#102,#104", 0, 1),
        ("#100,#102,#106", 0, 1), ("#105,#102", 0, 1),
        ("#105,#102,#100", 500, 0), ("#107,#102", 0, 1),
        ("#107,#102,#100", 500, 0),
    ] {
        let src = format!("#200=IFCPRODUCTDEFINITIONSHAPE($,$,({shapes}));#300=IFCWALL($,$,$,$,$,$,#200,$);");
        let out = scanner.process_chunk_internal(src.as_bytes(), offset, false);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[map], "{shapes}");
        assert_eq!(out.truncated_record_count, 0, "{shapes}");
        offset += src.len() as u64;
    }
}

// #13169 r4898786845: an unnamed shape in a 3D context can carry a
// mapped item. A primary Body still wins, in either document order.
#[test]
fn unlabeled_3d_shape_keeps_its_map_unless_a_body_wins() {
    let defs = b"#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
                 #3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);\
                 #4=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\
                 #5=IFCBLOCK(#2,1.,1.,1.);#6=IFCSHAPEREPRESENTATION(#3,'Body','CSG',(#5));\
                 #600=IFCREPRESENTATIONMAP(#2,#6);#40=IFCMAPPEDITEM(#600,#4);\
                 #500=IFCREPRESENTATIONMAP(#2,#6);#41=IFCMAPPEDITEM(#500,#4);\
                 #100=IFCSHAPEREPRESENTATION(#3,$,$,(#40));\
                 #101=IFCSHAPEREPRESENTATION(#3,'Body','MappedRepresentation',(#41));\
                 #102=IFCSHAPEREPRESENTATION(#3,'  ','',(#40));\
                 #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));\
                 #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#101));\
                 #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#100));\
                 #203=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));\
                 #204=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#6));";
    let walls = b"#300=IFCWALL($,$,$,$,$,$,#200,$);#301=IFCWALL($,$,$,$,$,$,#201,$);\
                  #302=IFCWALL($,$,$,$,$,$,#202,$);#303=IFCWALL($,$,$,$,$,$,#203,$);\
                  #304=IFCWALL($,$,$,$,$,$,#204,$);";
    for width in [1, defs.len()] {
        let mut scanner = UnboundedStreamScanner::new(true);
        for (i, piece) in defs.chunks(width).enumerate() {
            let out = scanner.process_chunk_internal(piece, (i * width) as u64, false);
            assert_eq!(out.truncated_record_count, 0);
        }
        let out = scanner.process_chunk_internal(walls, defs.len() as u64, true);
        assert_eq!(out.col(COL_PROD_IDS), &[300, 301, 302, 303, 304]);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[600, 500, 500, 600, 0]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

// #13169 r4898786845: unsupported and clipped labels are not absent labels.
#[test]
fn excluded_and_clipped_labels_do_not_become_legacy_maps() {
    let clipped = format!("$,'{}Curve2D'", " ".repeat(2049));
    for (labels, loss) in [("$,'Curve2D'", 0), ("'Axis','MappedRepresentation'", 0), (clipped.as_str(), 1)] {
        let defs = format!(
            "#40=IFCMAPPEDITEM(#600,#4);#100=IFCSHAPEREPRESENTATION(#3,{labels},(#40));\
             #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));"
        );
        let mut scanner = UnboundedStreamScanner::new(true);
        let first = scanner.process_chunk_internal(defs.as_bytes(), 0, false);
        assert_eq!(first.truncated_record_count, loss);
        let out = scanner.process_chunk_internal(b"#300=IFCWALL($,$,$,$,$,$,#200,$);", defs.len() as u64, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0]);
        assert_eq!(out.truncated_record_count, 0);
    }
}

#[test]
fn primary_body_beats_fallback_when_both_are_drawable() {
    // (#13169) Prefer drawable Body over earlier Body-FallBack, while preserving fallback-only products.
    let tier_ifc = "DATA;\n\
        #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
        #3=IFCLOCALPLACEMENT($,#2);\n\
        #500=IFCREPRESENTATIONMAP(#2,#501);\n\
        #600=IFCREPRESENTATIONMAP(#2,#601);\n\
        #40=IFCMAPPEDITEM(#500,#2);\n\
        #41=IFCMAPPEDITEM(#600,#2);\n\
        #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\n\
        #101=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#41));\n\
        #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100,#101));\n\
        #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));\n\
        #300=IFCWALL('0123456789abcdefghijkl',$,'Both',$,$,#3,#200,$);\n\
        #301=IFCWALL('0123456789abcdefghijk2',$,'FallbackOnly',$,$,#3,#201,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_tier = UnboundedStreamScanner::new(false);
    let o_tier = s_tier.process_chunk_internal(tier_ifc.as_bytes(), 0, true);
    assert_eq!(o_tier.col(COL_PROD_IDS), &[300, 301]);
    assert_eq!(o_tier.col(COL_PROD_REP_MAP_IDS), &[600, 500], "Body (#600) must beat earlier Body-FallBack (#500); fallback-only keeps #500");
}

#[test]
fn relationship_edges_share_one_chunk_budget() {
    // (#13169) Shared per-chunk property-edge cap across multiple records + single truncation count when span overflow also fires.
    let targets: String = (1..=1024u32).map(|i| format!("#{i}")).collect::<Vec<_>>().join(",");
    let rels_600: String = (2001..=2600u32).map(|i| format!("#{i}")).collect::<Vec<_>>().join(",");
    let two_rels = format!(
        "#9001=IFCRELDEFINESBYPROPERTIES('0123456789abcdefghijk1',$,$,$,({targets}),IFCPROPERTYSETDEFINITIONSET(({rels_600})));\n\
         #9002=IFCRELDEFINESBYPROPERTIES('0123456789abcdefghijk2',$,$,$,({targets}),IFCPROPERTYSETDEFINITIONSET(({rels_600})));\n"
    );
    let mut s_cap = UnboundedStreamScanner::new(true);
    let o_cap = s_cap.process_chunk_internal(two_rels.as_bytes(), 0, true);
    assert_eq!(o_cap.col(COL_PROP_KEYS).len(), 1_048_576, "two property records in one push share the 1,048,576 edge cap");
    assert_eq!(o_cap.truncated_record_count, 1, "only the second record hit the shared chunk cap");

    let rels_1024: String = (2001..=3024u32).map(|i| format!("#{i}")).collect::<Vec<_>>().join(",");
    let targets_1025: String = (1..=1025u32).map(|i| format!("#{i}")).collect::<Vec<_>>().join(",");
    let big_head = format!(
        "#9003=IFCRELDEFINESBYPROPERTIES('0123456789abcdefghijk3',$,$,$,({targets_1025}),IFCPROPERTYSETDEFINITIONSET(({rels_1024}))"
    );
    let mut s_once = UnboundedStreamScanner::new(true);
    let o_h = s_once.process_chunk_internal(big_head.as_bytes(), 0, false);
    assert_eq!(o_h.truncated_record_count, 0);
    // Close record >4 GiB later so BOTH span > u32::MAX AND cross-product > 1,048,576 trigger on the same record.
    let o_t = s_once.process_chunk_internal(b");\n", u64::from(u32::MAX) + 1024, true);
    assert_eq!(o_t.col(COL_PROP_KEYS).len(), 1_048_576);
    assert_eq!(o_t.truncated_record_count, 1, "single record exceeding both span and edge cap must count once, not twice");
}

#[test]
fn pending_placement_limit_counts_distinct_roots() {
    // (#13169) 16,385 distinct root placements in one chunk fill the 16,384 pending queue cap
    //     and report the dropped 16,385th placement via truncated_record_count (while duplicates do not charge the cap).
    let mut roots_ifc = String::from("DATA;\n#1=IFCCARTESIANPOINT((1.,2.,3.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n");
    for i in 10..16_395u32 {
        roots_ifc.push_str(&format!("#{i}=IFCLOCALPLACEMENT($,#2);\n"));
    }
    // Duplicate storey references to an already-queued placement must not consume queue capacity.
    roots_ifc.push_str("#90000=IFCBUILDINGSTOREY('0123456789abcdefghijkl',$,'Dup',$,$,#10,$,$,.ELEMENT.,0.);\n");
    roots_ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let mut s_roots = UnboundedStreamScanner::new(false);
    let o_roots = s_roots.process_chunk_internal(roots_ifc.as_bytes(), 0, true);
    assert_eq!(o_roots.col(COL_SHARED_PLACE_IDS).len(), 16_384);
    assert_eq!(o_roots.truncated_record_count, 1, "16,385th distinct pending root placement must report truncation");
}

#[test]
fn pending_spatial_references_survive_local_eviction() {
    // (#13169) Pending spatial placement IDs survive unrelated M_PLACEMENTS eviction across chunks.
    let mut s_evict = UnboundedStreamScanner::new(true);
    let id_mat = [1.0, 0.0, 0.0, 10.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    s_evict.seed_shared_placements(&[1], &[0], &id_mat);
    let mut ch1 = String::from(
        "#2=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #3=IFCAXIS2PLACEMENT3D(#2,$,$);\n\
         #50=IFCBUILDINGSTOREY('0123456789abcdefghijkl',$,'L1',$,$,#90000,$,$,.ELEMENT.,0.);\n",
    );
    for i in 1000..17_390u32 {
        ch1.push_str(&format!("#{i}=IFCLOCALPLACEMENT(#1,#3);\n"));
    }
    let o_ev1 = s_evict.process_chunk_internal(ch1.as_bytes(), 0, false);
    assert!(o_ev1.col(COL_SHARED_PLACE_IDS).is_empty(), "#90000 not yet defined in chunk 1");
    let ch2 = "#89998=IFCCARTESIANPOINT((5.,0.,0.));\n#89999=IFCAXIS2PLACEMENT3D(#89998,$,$);\n#90000=IFCLOCALPLACEMENT(#1,#89999);\n";
    let o_ev2 = s_evict.process_chunk_internal(ch2.as_bytes(), ch1.len() as u64, true);
    assert_eq!(o_ev2.col(COL_SHARED_PLACE_IDS), &[90_000], "pending storey placement #90000 must survive unrelated placement-table eviction");
}

#[test]
fn clipped_x2_names_drop_unpaired_surrogates() {
    // (#13169) Truncated \X2\ surrogate pairs must never keep a lone high surrogate (no U+FFFD).
    let mut s_sur = UnboundedStreamScanner::new(true);
    let mut cut_lone = String::from("\\PA\\").repeat(510); // 2,040 bytes
    cut_lone.push_str("\\X2\\D83DDE00\\X0\\"); // cap hits at 2,048 right after D83D
    let rec_lone = format!(
        "#6=IFCBUILDINGSTOREY('0123456789abcdefghijkl',$,'{cut_lone}',$,$,$,$,$,.ELEMENT.,1.0);\n"
    );
    let mut cut_second = String::from("\\PA\\").repeat(508); // 2,032 bytes
    cut_second.push_str("\\X2\\D83DDE00D83DDE00\\X0\\"); // first pair fits (2044), second high surrogate at 2048
    let rec_second = format!(
        "#7=IFCBUILDINGSTOREY('0123456789abcdefghijk2',$,'{cut_second}',$,$,$,$,$,.ELEMENT.,2.0);\n"
    );
    let o_sur = s_sur.process_chunk_internal(format!("{rec_lone}{rec_second}").as_bytes(), 0, true);
    assert_eq!(o_sur.spatial_node_names, vec!["", "\u{1F600}"], "lone high surrogate must be dropped without emitting U+FFFD, while complete pair is retained");
    assert_eq!(o_sur.spatial_node_elevations, vec![1.0, 2.0]);
}

#[test]
fn facility_part_common_emits_a_spatial_node() {
    // (#13169) IfcFacilityPartCommon must be emitted as a spatial summary node (K_SPATIAL_LAST).
    let fac_ifc = "DATA;\n\
        #51=IFCFACILITYPARTCOMMON('0123456789abcdefghijkl',$,'DeckCommon',$,$,$,$,$,.ELEMENT.,.NOTDEFINED.);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_fac = UnboundedStreamScanner::new(false);
    let o_fac = s_fac.process_chunk_internal(fac_ifc.as_bytes(), 0, true);
    assert_eq!(o_fac.col(COL_SPATIAL_NODE_IDS), &[51]);
    assert_eq!(o_fac.spatial_node_kinds, vec![6]);
    assert_eq!(o_fac.spatial_node_names, vec!["DeckCommon"]);
}

#[test]
fn non_drawable_body_allows_a_drawable_fallback() {
    // (#13169) Non-drawable direct Body (1 or 17 IfcCartesianPoints, IfcPolyline, or non-body RepType 'Point')
    //     must not suppress Body-FallBack's mapped item, while an eligible direct Body preserves 0.
    let elig_ifc = "DATA;\n\
        #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #2=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
        #3=IFCLOCALPLACEMENT($,#2);\n\
        #10=IFCPOLYLINE((#1,#1));\n\
        #11=IFCEXTRUDEDAREASOLID(#12,#2,#13,3.0);\n\
        #500=IFCREPRESENTATIONMAP(#2,#501);\n\
        #40=IFCMAPPEDITEM(#500,#2);\n\
        #100=IFCSHAPEREPRESENTATION($,'Body-FallBack','MappedRepresentation',(#40));\n\
        #101=IFCSHAPEREPRESENTATION($,'Body','Body',(#1));\n\
        #102=IFCSHAPEREPRESENTATION($,'Body','Body',(#10));\n\
        #103=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));\n\
        #104=IFCSHAPEREPRESENTATION($,'Body','Point',(#11));\n\
        #105=IFCSHAPEREPRESENTATION($,'Body','Body',(#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1,#1));\n\
        #201=IFCPRODUCTDEFINITIONSHAPE($,$,(#101,#100));\n\
        #202=IFCPRODUCTDEFINITIONSHAPE($,$,(#102,#100));\n\
        #203=IFCPRODUCTDEFINITIONSHAPE($,$,(#103,#100));\n\
        #204=IFCPRODUCTDEFINITIONSHAPE($,$,(#104,#100));\n\
        #205=IFCPRODUCTDEFINITIONSHAPE($,$,(#105,#100));\n\
        #301=IFCWALL('0123456789abcdefghijk1',$,'PointBody',$,$,#3,#201,$);\n\
        #302=IFCWALL('0123456789abcdefghijk2',$,'PolyBody',$,$,#3,#202,$);\n\
        #303=IFCWALL('0123456789abcdefghijk3',$,'SolidBody',$,$,#3,#203,$);\n\
        #304=IFCWALL('0123456789abcdefghijk4',$,'PointTypeBody',$,$,#3,#204,$);\n\
        #305=IFCWALL('0123456789abcdefghijk5',$,'SeventeenPointsBody',$,$,#3,#205,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let mut s_elig = UnboundedStreamScanner::new(false);
    let o_elig = s_elig.process_chunk_internal(elig_ifc.as_bytes(), 0, true);
    assert_eq!(o_elig.col(COL_PROD_IDS), &[301, 302, 303, 304, 305]);
    assert_eq!(
        o_elig.col(COL_PROD_REP_MAP_IDS),
        &[500, 500, 0, 500, 500],
        "non-drawable Body (#301/#302/#304/#305) must fall back to #500; eligible solid Body (#303) must keep 0"
    );
}

#[test]
fn truncated_planar_and_spatial_axes_are_refused() {
    // (#13169) Truncated IFCAXIS2PLACEMENT3D/2D (past 16 KiB body cap) must be refused rather than
    //     defaulting uncaptured RefDirection, while explicit $ in a complete axis still uses default direction.
    let pad = " ".repeat(16_384);
    let trunc_axis_ifc = format!(
        "DATA;\n{DIRECT_SHAPE}\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCDIRECTION((0.,1.,0.));\n\
         #3=IFCAXIS2PLACEMENT3D(#1,$,{pad}#2);\n\
         #4=IFCLOCALPLACEMENT($,#3);\n\
         #5=IFCCARTESIANPOINT((2.,0.,0.));\n\
         #6=IFCAXIS2PLACEMENT3D(#5,$,$);\n\
         #7=IFCLOCALPLACEMENT(#4,#6);\n\
         #8=IFCWALL('0123456789abcdefghijk1',$,'UnderTrunc3D',$,$,#7,#99,$);\n\
         #13=IFCAXIS2PLACEMENT2D(#1,{pad}#2);\n\
         #14=IFCLOCALPLACEMENT($,#13);\n\
         #15=IFCWALL('0123456789abcdefghijk2',$,'UnderTrunc2D',$,$,#14,#99,$);\n\
         #23=IFCAXIS2PLACEMENT3D(#5,$,$);\n\
         #24=IFCLOCALPLACEMENT($,#23);\n\
         #25=IFCWALL('0123456789abcdefghijk3',$,'CompleteDefault',$,$,#24,#99,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let mut s_tax = UnboundedStreamScanner::new(false);
    let o_tax = s_tax.process_chunk_internal(trunc_axis_ifc.as_bytes(), 0, true);
    assert_eq!(o_tax.truncated_record_count, 2, "both truncated axes must report truncation");
    assert_eq!(o_tax.col(COL_PROD_IDS), &[8, 15, 25]);
    assert_eq!(o_tax.col(COL_PROD_UNRESOLVED_PARENT), &[4, 14, 0], "truncated 3D/2D axes must be refused while complete $ axis resolves");
    assert_eq!(o_tax.col(COL_SHARED_PLACE_IDS), &[24], "truncated root placements #4 and #14 must not publish default-direction shared matrices");
    assert_eq!(&o_tax.prod_world_xyz[6..9], &[2.0, 0.0, 0.0]);
}

// #15083 (case 1): clearing drawable items across a chunk boundary must not
// lose recent bodies or report a partial index when the product is intact.
#[test]
fn drawable_bodies_across_chunk_boundary_do_not_report_partial_index() {
    let head = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
        #1=IFCDIRECTION((0.,0.,1.));\n#2=IFCDIRECTION((1.,0.,0.));\n\
        #3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,#1,#2);\n\
        #5=IFCLOCALPLACEMENT($,#4);\n\
        #6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n";
    let scan_parts = |parts: &[&[u8]]| {
        let mut scanner = UnboundedStreamScanner::new(false);
        let (mut at, mut truncated, mut prods, mut unresolved, mut maps) = (0u64, 0u32, Vec::new(), Vec::new(), Vec::new());
        for &part in parts {
            let out = scanner.process_chunk_internal(part, at, false);
            truncated += out.truncated_record_count;
            prods.extend_from_slice(out.col(COL_PROD_IDS));
            unresolved.extend_from_slice(out.col(COL_PROD_UNRESOLVED_PARENT));
            maps.extend_from_slice(out.col(COL_PROD_REP_MAP_IDS));
            at += part.len() as u64;
        }
        let end = scanner.process_chunk_internal(&[], at, true);
        assert!(!end.truncated_eof);
        truncated += end.truncated_record_count;
        (truncated, prods, unresolved, maps)
    };
    for n in [16_000usize, 17_000] {
        let mut a = String::from(head);
        for i in 0..n {
            a.push_str(&format!("#{}=IFCFACETEDBREP(#9);\n", 100 + i));
        }
        let last_id = 100 + n - 1;
        let b = format!(
            "#90001=IFCSHAPEREPRESENTATION(#6,'Body','Brep',(#{last_id}));\n\
             #90002=IFCPRODUCTDEFINITIONSHAPE($,$,(#90001));\n\
             #90003=IFCWALL('0000000000000000000001',$,'w',$,$,#5,#90002,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let whole = format!("{a}{b}");
        let (t_one, p_one, u_one, _) = scan_parts(&[whole.as_bytes()]);
        assert_eq!((t_one, p_one.as_slice(), u_one.as_slice()), (0, &[90003][..], &[0][..]), "one chunk n={n}");
        let (t_two, p_two, u_two, _) = scan_parts(&[a.as_bytes(), b.as_bytes()]);
        assert_eq!((t_two, p_two.as_slice(), u_two.as_slice()), (0, &[90003][..], &[0][..]), "two chunks n={n}");
        let small: Vec<&[u8]> = whole.as_bytes().chunks(4096).collect();
        let (t_small, p_small, u_small, _) = scan_parts(&small);
        assert_eq!((t_small, p_small.as_slice(), u_small.as_slice()), (0, &[90003][..], &[0][..]), "4 KiB windows n={n}");
    }
    // A mapped item immediately before the boundary after 17,000 bodies still keeps its map hint.
    let mut mapped_a = String::from(head);
    for i in 0..17_000usize {
        mapped_a.push_str(&format!("#{}=IFCFACETEDBREP(#9);\n", 100 + i));
    }
    mapped_a.push_str("#500=IFCREPRESENTATIONMAP(#4,#90000);\n#89999=IFCMAPPEDITEM(#500,#4);\n");
    let mapped_b = "#90001=IFCSHAPEREPRESENTATION(#6,'Body','MappedRepresentation',(#89999));\n\
        #90002=IFCPRODUCTDEFINITIONSHAPE($,$,(#90001));\n\
        #90003=IFCWALL('0000000000000000000002',$,'m',$,$,#5,#90002,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let (t_map, p_map, u_map, m_map) = scan_parts(&[mapped_a.as_bytes(), mapped_b.as_bytes()]);
    assert_eq!((t_map, p_map.as_slice(), u_map.as_slice(), m_map.as_slice()), (0, &[90003][..], &[0][..], &[500][..]));
    // Referencing an older body past two generations still reports the product with 0 loss.
    let mut far_a = String::from(head);
    for i in 0..35_000usize {
        far_a.push_str(&format!("#{}=IFCFACETEDBREP(#9);\n", 100 + i));
    }
    let far_b = "#90001=IFCSHAPEREPRESENTATION(#6,'Body','Brep',(#100));\n\
        #90002=IFCPRODUCTDEFINITIONSHAPE($,$,(#90001));\n\
        #90003=IFCWALL('0000000000000000000003',$,'old',$,$,#5,#90002,$);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let (t_far, p_far, u_far, _) = scan_parts(&[far_a.as_bytes(), far_b.as_bytes()]);
    assert_eq!((t_far, p_far.as_slice(), u_far.as_slice()), (0, &[90003][..], &[0][..]));
}

// #15083 (case 2): an unpublished placement whose scratch inputs are evicted at
// a chunk boundary leaves products with prodUnresolvedParent for late lookup
// and must not report a partial index.
#[test]
fn unpublished_placement_eviction_does_not_report_partial_index() {
    // Subcase A: shared placement before boundary with 1 child, points evicted,
    // 2nd child arrives in chunk 2, axes evicted at chunk 3.
    let mut c1 = String::from(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#5=IFCLOCALPLACEMENT($,#2);\n\
         #21=IFCCARTESIANPOINT((10.,20.,30.));#22=IFCDIRECTION((0.,0.,1.));#23=IFCDIRECTION((1.,0.,0.));\n\
         #20=IFCAXIS2PLACEMENT3D(#21,#22,#23);\n\
         #10=IFCLOCALPLACEMENT(#5,#20);\n\
         #30=IFCAXIS2PLACEMENT3D(#1,$,$);#11=IFCLOCALPLACEMENT(#10,#30);\n",
    );
    for id in 1000..1000 + 32_769u32 {
        c1.push_str(&format!("#{id}=IFCCARTESIANPOINT((1.,2.,3.));\n"));
    }
    let mut c2 = format!(
        "{DIRECT_SHAPE}\n#32=IFCCARTESIANPOINT((0.,0.,0.));#31=IFCAXIS2PLACEMENT3D(#32,$,$);#12=IFCLOCALPLACEMENT(#10,#31);\n\
         #90003=IFCWALL('0000000000000000000001',$,'w',$,$,#12,#99,$);\n"
    );
    for id in 50_000..50_000 + 16_385u32 {
        c2.push_str(&format!("#{id}=IFCAXIS2PLACEMENT3D(#32,$,$);\n"));
    }
    let mut scanner = UnboundedStreamScanner::new(true);
    let o1 = scanner.process_chunk_internal(c1.as_bytes(), 0, false);
    let o2 = scanner.process_chunk_internal(c2.as_bytes(), c1.len() as u64, false);
    let o3 = scanner.process_chunk_internal(&[], (c1.len() + c2.len()) as u64, true);
    assert_eq!(o1.truncated_record_count + o2.truncated_record_count + o3.truncated_record_count, 0);
    assert_eq!(o2.col(COL_PROD_IDS), &[90003]);
    assert_eq!(o2.col(COL_PROD_UNRESOLVED_PARENT), &[10]);

    // Subcase B: root placement waiting on a forward direction across a boundary where points evict.
    let mut r1 = String::from(
        "#10=IFCLOCALPLACEMENT($,#20);#20=IFCAXIS2PLACEMENT3D(#21,#22,#23);\n\
         #21=IFCCARTESIANPOINT((1.,2.,3.));#22=IFCDIRECTION((0.,0.,1.));\n",
    );
    for id in 1000..1000 + 32_769u32 {
        r1.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));\n"));
    }
    let r2 = format!(
        "{DIRECT_SHAPE}#23=IFCDIRECTION((1.,0.,0.));\n\
         #90004=IFCWALL('0000000000000000000002',$,'r',$,$,#10,#99,$);\n"
    );
    let mut s_root = UnboundedStreamScanner::new(true);
    let ro1 = s_root.process_chunk_internal(r1.as_bytes(), 0, false);
    let ro2 = s_root.process_chunk_internal(r2.as_bytes(), r1.len() as u64, true);
    assert_eq!(ro1.truncated_record_count + ro2.truncated_record_count, 0);
    assert_eq!(ro2.col(COL_PROD_IDS), &[90004]);
    assert_eq!(ro2.col(COL_PROD_UNRESOLVED_PARENT), &[10]);
}

// #15083 (control): genuinely unreadable, refused, truncated, or oversized records
// must still be counted in truncated_record_count / oversized_id_count / truncated_eof.
#[test]
fn unreadable_and_skipped_records_still_report_partial_index() {
    let mut scanner = UnboundedStreamScanner::new(true);
    let src = format!(
        "{DIRECT_SHAPE}\n\
         #30=IFCWALL('0000000000000000000001',$,'RefusedRep',$,$,$,#4294967296,$);\n\
         #31=IFCWALL('0000000000000000000002',$,'RefusedPlace',$,$,#4294967296,#99,$);\n\
         #32=IFCWALL('it's',$,'BadQuote',$,$,$,#99,$);\n\
         #33=IFCWALL('0000000000000000000004',$,'OverCap',$,$,$,#99,$){};\n\
         #35=IFCBUILDINGSTOREY($,$,'{}',$,$,$,$,$,.ELEMENT.,0.);\n\
         #36=IFCMAPPEDITEM(#4294967296,#2);\n\
         #37=IFCAXIS2PLACEMENT3D(#4294967296,$,$);\n\
         #38=IFCLOCALPLACEMENT(#4294967296,#2);\n\
         #4294967296=IFCWALL('0000000000000000000005',$,'OversizedId',$,$,$,#99,$);\n\
         #34=IFCWALL('0000000000000000000006'",
        " ".repeat(17_000),
        "S".repeat(2049),
    );
    let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
    assert_eq!(
        out.truncated_record_count, 8,
        "refused rep, refused placement, bad quote, oversized body, clipped string, \
         refused mapped item, refused axis, and refused local placement must each count"
    );
    assert_eq!(out.oversized_id_count, 1, "oversized ID must still count");
    assert!(out.truncated_eof, "EOF-truncated record must set truncated_eof");
    assert_eq!(out.col(COL_PROD_IDS), &[31, 33], "skipped walls (#30, #32, #34, #4294967296) must not appear as products");

    // Evicting an already-published shared placement invalidated by a redefinition still counts.
    let mut s_pub = UnboundedStreamScanner::new(true);
    let c0 = b"#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#10=IFCLOCALPLACEMENT($,#2);";
    let p0 = s_pub.process_chunk_internal(c0, 0, false);
    assert_eq!(p0.col(COL_SHARED_PLACE_IDS), &[10]);
    assert_eq!(p0.truncated_record_count, 0);
    let mut c1 = String::from("#10=IFCLOCALPLACEMENT($,#20);#20=IFCAXIS2PLACEMENT3D(#21,$,$);");
    for id in 20_000..36_384u32 {
        c1.push_str(&format!("#{id}=IFCAXIS2PLACEMENT3D(#21,$,$);"));
    }
    let p1 = s_pub.process_chunk_internal(c1.as_bytes(), c0.len() as u64, false);
    let p2 = s_pub.process_chunk_internal(&[], (c0.len() + c1.len()) as u64, true);
    assert_eq!(p1.truncated_record_count + p2.truncated_record_count, 1);
}

// #15083 (F1): refused or absent IfcMappedItem.MappingSource must still report a partial index.
#[test]
fn refused_mapped_item_source_reports_partial_index() {
    for (item, label) in [
        ("#40=IFCMAPPEDITEM(#4294967296,#2);", "refused"),
        ("#40=IFCMAPPEDITEM($,#2);", "absent"),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let src = format!(
            "{item}\
             #100=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#40));\
             #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));\
             #300=IFCWALL('0000000000000000000001',$,'w',$,$,$,#200,$);"
        );
        let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0], "{label}");
        assert_eq!(out.truncated_record_count, 1, "{label}");
    }
}

// #15083 (F2): refused or missing refs on Axis2Placement and LocalPlacement must
// report a partial index even when unpublished scratch placements are evicted.
#[test]
fn refused_axis_and_local_placement_report_partial_index() {
    let mut src = String::from(
        "#20=IFCAXIS2PLACEMENT3D(#4294967296,$,$);#10=IFCLOCALPLACEMENT($,#20);\n",
    );
    for id in 1000..1000 + 16_385u32 {
        src.push_str(&format!("#{id}=IFCAXIS2PLACEMENT3D(#1,$,$);\n"));
    }
    let tail = format!(
        "{DIRECT_SHAPE}#30=IFCWALL('0000000000000000000001',$,'w',$,$,#10,#99,$);\n"
    );
    let mut scanner = UnboundedStreamScanner::new(true);
    let o1 = scanner.process_chunk_internal(src.as_bytes(), 0, false);
    let o2 = scanner.process_chunk_internal(tail.as_bytes(), src.len() as u64, true);
    assert_eq!(o1.truncated_record_count + o2.truncated_record_count, 1);
    assert_eq!(o2.col(COL_PROD_UNRESOLVED_PARENT), &[10]);

    for (rec, label) in [
        ("#25=IFCAXIS2PLACEMENT2D(#1,#4294967296);", "refused-2d-dir"),
        ("#26=IFCLOCALPLACEMENT(#4294967296,#2);", "refused-parent"),
        ("#27=IFCLOCALPLACEMENT($,$);", "absent-axis"),
    ] {
        let mut s = UnboundedStreamScanner::new(true);
        let out = s.process_chunk_internal(rec.as_bytes(), 0, true);
        assert_eq!(out.truncated_record_count, 1, "{label}");
    }
}

// #15083 (F3): evicting an unpublished non-root shared placement must still
// record its omission so a later redefinition re-promotes after compaction.
#[test]
fn redefined_non_root_shared_placement_repromotes_after_compaction() {
    let mut c1 = String::from(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#5=IFCLOCALPLACEMENT($,#2);\n\
         #21=IFCCARTESIANPOINT((1.,2.,3.));#22=IFCDIRECTION((0.,0.,1.));\
         #20=IFCAXIS2PLACEMENT3D(#21,#22,#23);\n\
         #10=IFCLOCALPLACEMENT(#5,#20);\n\
         #11=IFCLOCALPLACEMENT(#10,#2);#12=IFCLOCALPLACEMENT(#10,#2);\n",
    );
    for id in 1000..1000 + 16_385u32 {
        c1.push_str(&format!("#{id}=IFCLOCALPLACEMENT(#5,#2);\n"));
    }
    for id in 30_000..30_000 + 32_769u32 {
        c1.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,0.,0.));\n"));
    }
    let c2 = b"#3=IFCCARTESIANPOINT((4.,5.,6.));#4=IFCAXIS2PLACEMENT3D(#3,$,$);\
               #10=IFCLOCALPLACEMENT(#5,#4);\n";
    let mut scanner = UnboundedStreamScanner::new(true);
    let o1 = scanner.process_chunk_internal(c1.as_bytes(), 0, false);
    assert_eq!(o1.truncated_record_count, 0);
    assert!(!o1.col(COL_SHARED_PLACE_IDS).contains(&10));
    let o2 = scanner.process_chunk_internal(c2, c1.len() as u64, true);
    assert_eq!(o2.truncated_record_count, 0);
    assert_eq!(o2.col(COL_SHARED_PLACE_IDS), &[10], "redefined non-root #10 must re-promote after compaction");
    assert_eq!([o2.shared_place_mats[3], o2.shared_place_mats[7], o2.shared_place_mats[11]], [4., 5., 6.]);
}

// #15083 (F5): redefining a drawable item as a placement item, invalid mapped
// item, or non-representation entity must clear any stale drawable map ID.
#[test]
fn redefined_drawable_clears_stale_map_id() {
    for (redef, expected_loss, label) in [
        ("#40=IFCCARTESIANPOINT((0.,0.,0.));", 0u32, "point"),
        ("#40=IFCMAPPEDITEM(#4294967296,#2);", 1u32, "refused-mapped"),
        ("#40=IFCPERSON($,'p',$,$,$,$,$,$);", 0u32, "non-rep"),
    ] {
        let mut scanner = UnboundedStreamScanner::new(true);
        let src = format!(
            "#40=IFCMAPPEDITEM(#500,#2);{redef}\
             #100=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#40));\
             #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));\
             #300=IFCWALL('0000000000000000000001',$,'w',$,$,$,#200,$);"
        );
        let out = scanner.process_chunk_internal(src.as_bytes(), 0, true);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0], "{label}");
        assert_eq!(out.truncated_record_count, expected_loss, "{label}");
    }

    // Also clear when #40 has already retired into the older drawable generation.
    let mut c1 = String::from("#40=IFCMAPPEDITEM(#500,#2);");
    for id in 1000..1000 + 16_384u32 {
        c1.push_str(&format!("#{id}=IFCFACETEDBREP(#9);"));
    }
    let c2 = b"#40=IFCAXIS2PLACEMENT3D(#1,$,$);\
               #100=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#40));\
               #200=IFCPRODUCTDEFINITIONSHAPE($,$,(#100));\
               #300=IFCWALL('0000000000000000000001',$,'w',$,$,$,#200,$);";
    let mut scanner = UnboundedStreamScanner::new(true);
    let o1 = scanner.process_chunk_internal(c1.as_bytes(), 0, false);
    assert_eq!(o1.truncated_record_count, 0);
    let o2 = scanner.process_chunk_internal(c2, c1.len() as u64, true);
    assert_eq!(o2.col(COL_PROD_REP_MAP_IDS), &[0], "retired generation cleared");
    assert_eq!(o2.truncated_record_count, 0);
}

#[test]
fn absent_placement_is_unresolved_while_origin_placement_resolves() {
    // (#14994) ObjectPlacement = $ has unknown world position (its geometry may be
    // kilometres from the origin) without counting as a record loss, while an explicit
    // placement at (0,0,0) remains resolved at the origin.
    let src = "DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#10=IFCLOCALPLACEMENT($,#2);
#20=IFCCARTESIANPOINT((8000.,0.,0.));
#21=IFCAXIS2PLACEMENT3D(#20,$,$);
#22=IFCDIRECTION((0.,0.,1.));
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,1.);
#24=IFCEXTRUDEDAREASOLID(#23,#21,#22,3.);
#25=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#26=IFCSHAPEREPRESENTATION(#25,'Body','SweptSolid',(#24));
#99=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#30=IFCWALL('0123456789abcdefghijk1',$,'NoPlacement',$,$,$,#99,$);
#31=IFCWALL('0123456789abcdefghijk2',$,'OriginPlacement',$,$,#10,#99,$);
#32=IFCWALL('0123456789abcdefghijk3',$,'Missing',$,$,#777,#99,$);
#33=IFCLOCALPLACEMENT(#33,#2);
#34=IFCWALL('0123456789abcdefghijk4',$,'Broken',$,$,#33,#99,$);
#40=IFCREPRESENTATIONMAP(#2,#26);
#41=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#42=IFCMAPPEDITEM(#40,#41);
#43=IFCSHAPEREPRESENTATION(#25,'Body','MappedRepresentation',(#42));
#44=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));
#45=IFCWALLTYPE('0123456789abcdefghijk5',$,'Type',$,$,$,(#40),$,$,.STANDARD.);
#46=IFCWALL('0123456789abcdefghijk6',$,'Typed',$,$,$,#44,$);
#47=IFCRELDEFINESBYTYPE('0123456789abcdefghijk7',$,$,$,(#46),#45);
ENDSEC;END-ISO-10303-21;";
    let wall_start = src.find("#30=IFCWALL").unwrap();
    for split in [0, wall_start, wall_start + 4] {
        let mut scanner = UnboundedStreamScanner::new(false);
        if split > 0 {
            let first = scanner.process_chunk_internal(&src.as_bytes()[..split], 0, false);
            assert!(first.col(COL_PROD_IDS).is_empty());
            assert_eq!(first.truncated_record_count, 0);
        }
        let out = scanner.process_chunk_internal(&src.as_bytes()[split..], split as u64, true);
        assert_eq!(out.col(COL_PROD_IDS), &[30, 31, 32, 34, 46]);
        assert_eq!(out.col(COL_PROD_REP_MAP_IDS), &[0, 0, 0, 0, 40]);
        assert_eq!(out.col(COL_TYPE_KEYS), &[46]);
        assert_eq!(out.col(COL_TYPE_VALS), &[45]);
        assert_eq!(
            out.col(COL_PROD_UNRESOLVED_PARENT),
            &[30, 0, 777, 33, 46],
            "placement $ must be marked unknown while real origin placement resolves (split {split})"
        );
        assert_eq!(&out.prod_world_xyz[3..6], &[0.0, 0.0, 0.0]);
        assert_eq!(out.truncated_record_count, 0, "valid $ placement must not count as a truncated record");
    }
}
