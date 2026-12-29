// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `QuantityKind`, the one vocabulary for the seven quantity classes (EXPORT-DATA-17).

use super::*;

#[test]
fn every_spelling_derives_from_the_one_kind() {
    for kind in QuantityKind::ALL {
        let name = kind.as_str();
        assert_eq!(kind.ifc_entity(), format!("IfcQuantity{name}"));
        assert_eq!(kind.keyword(), format!("IFCQUANTITY{}", name.to_uppercase()));
        assert_eq!(kind.lower(), name.to_lowercase());
        assert_eq!(QuantityKind::parse(name), Some(kind));
        assert_eq!(QuantityKind::from_keyword(&kind.keyword().to_lowercase()), Some(kind));
        assert_eq!(QuantityKind::of(&ifc_lite_core::ifc_type_from_keyword(kind.keyword())), Some(kind));
    }
    assert_eq!(QuantityKind::from_keyword("IFCQUANTITYCOMPLEX"), None);
    assert_eq!(QuantityKind::parse("length"), None);
}

/// `Number` is read only by the opt-in analysis view until C6-14.
#[test]
fn flat_export_mode_still_drops_number() {
    let n = IfcType::IfcQuantityNumber;
    assert_eq!(quantity_kind(&n, QuantityDecodeMode::FlatExport), None);
    assert_eq!(quantity_kind(&n, QuantityDecodeMode::AuthoredAnalysis), Some(QuantityKind::Number));
}

fn model(data: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n")
}

/// B212: one dangling `Quantities` member used to drop the whole set
/// (`resolve_ref_list(..).ok()?`). It is one rejected member, with its id, and
/// the siblings that resolve are kept.
#[test]
fn a_dangling_member_is_one_rejected_member_not_the_set() {
    let ifc = model(
        "#20=IFCQUANTITYLENGTH('Length',$,$,2.5,$);\n\
         #30=IFCELEMENTQUANTITY('Qset0000000000000000B212',$,'Qto_Dangling',$,$,(#20,#999));",
    );
    let bytes = ifc.as_bytes();
    let index = std::sync::Arc::new(ifc_lite_core::build_entity_index(bytes));
    let mut decoder = EntityDecoder::with_arc_index(bytes, index);
    let def = decoder.decode_by_id(30).unwrap();
    let decoded = decode_quantity_records(&mut decoder, &def, None, QuantityDecodeMode::AuthoredAnalysis)
        .expect("the set survives its dangling member");
    assert_eq!(decoded.name, "Qto_Dangling");
    assert_eq!(decoded.records.iter().map(|r| r.id).collect::<Vec<_>>(), [20]);
    assert_eq!((decoded.rejected_members, decoded.first_rejected_id), (1, Some(999)));
    let flat = decode_quantity_set(&mut decoder, &def).expect("flat export keeps the set");
    assert_eq!(flat.quantities.len(), 1);
}

/// B212: the server's quantity table kept an earlier record of a duplicated id
/// as a second row, dropped a set with no `Name`, and kept a quantity with an
/// empty name. It now reads each id at its last record, keeps the unnamed set
/// under `''`, and skips the unnamed quantity, as `quantity.rs` and the
/// browser's `readQuantitySetRecord` do.
#[test]
fn the_server_quantity_table_reads_like_the_other_quantity_paths() {
    let ifc = model(
        "#20=IFCQUANTITYLENGTH('Length',$,$,2.5,$);\n\
         #21=IFCQUANTITYAREA('',$,$,4.,$);\n\
         #30=IFCELEMENTQUANTITY('Qset0000000000000000B212',$,'Qto_Shadowed',$,$,(#20));\n\
         #30=IFCELEMENTQUANTITY('Qset0000000000000000B212',$,'Qto_Last',$,$,(#20));\n\
         #31=IFCELEMENTQUANTITY('Qset0000000000000001B212',$,$,$,$,(#20,#21));",
    );
    let dm = crate::data_model::extract_data_model(&ifc);
    let mut sets: Vec<_> = dm
        .quantity_sets
        .iter()
        .map(|s| (s.qset_id, s.qset_name.as_str(), s.quantities.iter().map(|q| q.quantity_name.as_str()).collect::<Vec<_>>()))
        .collect();
    sets.sort();
    assert_eq!(sets, [(30, "Qto_Last", vec!["Length"]), (31, "", vec!["Length"])]);
}
