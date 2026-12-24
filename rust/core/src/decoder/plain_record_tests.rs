// SPDX-License-Identifier: MPL-2.0
//! A record read the short way is the record the general reader gives.
use super::*;
use crate::{build_entity_index, parse_entity, EntityDecoder};

/// Records of the kinds a product owns. Each must take the short way.
const PLAIN: [&str; 16] = [
    "#12=IFCLOCALPLACEMENT(#3,#4);",
    "#12=IFCLOCALPLACEMENT($,#4);",
    "#4=IFCAXIS2PLACEMENT3D(#5,$,$);",
    "#4 = IFCAXIS2PLACEMENT3D ( #5 , #6 , #7 ) ;",
    "#7=IFCMAPPEDITEM(#8,#9);",
    "#8=IFCREPRESENTATIONMAP(#10,#11);",
    "#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#14,#15));",
    "#14=IFCSHAPEREPRESENTATION(#1,'Body','MappedRepresentation',(#7));",
    "#5=IFCCARTESIANPOINT((0.,-1.5E-3,12));",
    "#9=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#5,1.,$);",
    "#20=IFCWALL('3Bvg7$qHb0gP37$Qz2vN1k',#2,'It''s (1,2)','\\X2\\00FC\\X0\\',$,#12,#13,'',.SOLIDWALL.);",
    "#21=IfcDirection((.5,+1,-0.));",
    "#22=IFCNOTATYPE(*,.T.,.5,'\\S\\'',('a),b',$,.U.));",
    "#23=IFCPOLYLOOP\r\n(/* first, */(#1,\n#2,#3)/* ) */);",
    "#0024=IFCBLOCK(#007,1.,2.,3.);",
    "#25=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.); trailing text",
];

/// Records only the general reader may judge.
const GENERAL: [&str; 14] = [
    "#1=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#2);",
    "#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.)));",
    "#1=IFCCARTESIANPOINT((1.E999,0.,0.));",
    "#1=IFCPIXELTEXTURE(\"0FF\");",
    "#1=IFCBUILDINGELEMENTPART();",
    "#1=IFCPOLYLOOP(());",
    "#1=IFCCARTESIANPOINT((1.52.3,0.));",
    "#1=IFCLOCALPLACEMENT($,#99999999999);",
    "#1=IFCLOCALPLACEMENT($,#4)",
    "#1=IFCLOCALPLACEMENT($ #4);",
    "#1=IFCLOCALPLACEMENT($,#4,);",
    "#1=IFCDOOR('a,$);",
    "#1=IFCLOCALPLACEMENT(/* open,#4);",
    "#1=IFCINDEXEDCOLOURMAP(1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1);",
];

fn short(record: &[u8]) -> Option<String> {
    read(record, 0, record.len()).map(|entity| format!("{entity:?}"))
}

/// What the general reader gives, and whether it saw a REAL `f64` cannot hold.
fn general(record: &[u8]) -> Option<(String, bool)> {
    let (id, ifc_type, tokens) = parse_entity(record).ok()?;
    let mut unrepresentable = false;
    let values = tokens.iter().map(|token| AttributeValue::from_token_noting(token, &mut unrepresentable)).collect();
    Some((format!("{:?}", DecodedEntity::new(id, ifc_type, values)), unrepresentable))
}

#[test]
fn a_plain_record_takes_the_short_way_and_gives_the_same_values() {
    for record in PLAIN {
        let expected = general(record.as_bytes()).expect(record);
        assert_eq!((short(record.as_bytes()), false), (Some(expected.0), expected.1), "{record}");
    }
}

#[test]
fn every_other_record_is_left_to_the_general_reader() {
    for record in GENERAL {
        assert_eq!(short(record.as_bytes()), None, "{record}");
    }
    let wide = format!("#1=IFCPOLYLOOP(({}));", vec!["#2"; MAX_MEMBERS + 1].join(","));
    assert_eq!(short(wide.as_bytes()), None);
    assert!(short(wide.replacen("#2,", "", 1).as_bytes()).is_some());
    assert!(read(b"#1=IFCX($);", 5, 3).is_none() && read(b"#1=IFCX($);", 0, 99).is_none());
}

/// Every record with one byte replaced, added or removed at every place.
#[test]
fn a_damaged_record_is_never_read_differently() {
    let bytes = b"#,()'\"$*.;=/\\ \n0E-Sa_\xFF";
    let (mut compared, mut read_short) = (0, 0);
    for record in PLAIN.iter().chain(&GENERAL) {
        let record = record.as_bytes();
        for at in 0..record.len() {
            let mut check = |damaged: &[u8]| {
                compared += 1;
                if let Some(value) = short(damaged) {
                    read_short += 1;
                    let text = String::from_utf8_lossy(damaged);
                    assert_eq!(general(damaged), Some((value, false)), "{text}");
                }
            };
            check(&[&record[..at], &record[at + 1..]].concat());
            for &byte in bytes {
                check(&[&record[..at], &[byte], &record[at + 1..]].concat());
                check(&[&record[..at], &[byte], &record[at..]].concat());
            }
        }
    }
    assert!(compared > 40_000 && read_short > 5_000, "{read_short} of {compared}");
}

#[test]
fn a_plain_record_keeps_no_spare_room() {
    let record = PLAIN[7].as_bytes();
    let entity = read(record, 0, record.len()).unwrap();
    assert_eq!(entity.attributes.capacity(), entity.attributes.len());
    let items = entity.get_list(3).unwrap();
    assert_eq!(items.len(), 1);
}

/// The index can point one id at another record's bytes. The short way must
/// not store that record under the wrong id.
#[test]
fn a_record_of_another_id_is_not_stored_as_the_one_asked_for() {
    let content = "#1=IFCLOCALPLACEMENT($,#4);";
    let mut index = build_entity_index(content);
    let span = index[&1];
    index.insert(7, span);
    let mut decoder = EntityDecoder::with_index(content, index);
    assert_eq!(decoder.decode_by_id(7).unwrap().id, 1);
    assert!(decoder.get_cached(7).is_none(), "nothing stored under 7");
    assert!(decoder.decode_at_with_id(7, span.0, span.1).is_ok());
    assert!(decoder.get_cached(7).is_none());
}
