// SPDX-License-Identifier: MPL-2.0
//! Unit tests for `enumerated_tokens` and `pset_lines` parity with TS
//! `enumeratedValueTokens` (explicit `data_type` + `valueType` checks, #12552).

use serde_json::Value;

use super::super::base::{pvt, BaseSets, Prop};
use super::super::collect::collect;
use super::super::cow::SourceEnumeration;
use super::super::overlay::Overlay;
use super::super::pass::Pass;
use super::super::source::Source;
use super::{enumerated_tokens, generate};

const FIXTURE: &[u8] = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'P',$,$,$,$,$,$);\n\
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,.STANDARD.);\n\
#20=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('NEW'),IFCLABEL('EXISTING')),$);\n\
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n\
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21));\n\
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

fn enum_source(tokens: &[(&str, &str)], declared_data_type: Option<Option<&str>>) -> SourceEnumeration {
    SourceEnumeration {
        reference: 20,
        tokens: tokens.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect(),
        unit_ref: None,
        declared_data_type: declared_data_type.map(|o| o.map(str::to_string)),
    }
}

fn prop(ty: u8, value: &str, data_type: Option<&str>) -> Prop {
    let src = Source::index(FIXTURE);
    let mut base = BaseSets::new(&src, "IFC4", &[8].into_iter().collect());
    let mut status = base.psets(&Overlay::default(), 8).into_iter()
        .flat_map(|set| set.properties)
        .find(|property| property.name == "Status")
        .expect("fixture Status property");
    status.ty = ty;
    status.value = Value::String(value.to_string());
    status.data_type = data_type.map(str::to_string);
    status
}

#[test]
fn declared_data_type_gates_enumerated_tokens_like_ts() {
    let src = Source::index(FIXTURE);
    let pass = Pass::new(&src, "IFC4", Overlay::default());
    let labels = [("NEW", "IFCLABEL('NEW')"), ("EXISTING", "IFCLABEL('EXISTING')")];

    // Conflicting explicit declared_data_type (IFCTEXT on IFCLABEL enum) falls back to single value.
    let s_conflict = enum_source(&labels, Some(Some("IFCTEXT")));
    assert!(enumerated_tokens(&pass, Some(&s_conflict), &prop(pvt::STRING, "EXISTING", Some("IfcText"))).is_none());

    // Matching explicit declared_data_type (IFCLABEL on IFCLABEL enum) stays enumerated.
    let s_match = enum_source(&labels, Some(Some("IFCLABEL")));
    assert_eq!(
        enumerated_tokens(&pass, Some(&s_match), &prop(pvt::STRING, "EXISTING", Some("IfcLabel"))),
        Some((20, vec!["IFCLABEL('EXISTING')".to_string()]))
    );

    // Conflicting named valueType (Label) + explicit declared_data_type (IFCTEXT) falls back; Label + IFCLABEL stays enumerated.
    assert!(enumerated_tokens(&pass, Some(&s_conflict), &prop(pvt::LABEL, "EXISTING", Some("IfcText"))).is_none());
    assert!(enumerated_tokens(&pass, Some(&s_match), &prop(pvt::LABEL, "EXISTING", Some("IfcLabel"))).is_some());

    // Direct caller (declared_data_type: None) reads prop.data_type.
    let s_direct = enum_source(&labels, None);
    assert!(enumerated_tokens(&pass, Some(&s_direct), &prop(pvt::STRING, "EXISTING", Some("IfcText"))).is_none());
    assert!(enumerated_tokens(&pass, Some(&s_direct), &prop(pvt::STRING, "EXISTING", Some("IfcLabel"))).is_some());

    // Overlay edit with no declared dataType (Some(None)) ignores inherited base prop.data_type on heterogeneous enums (e.g. IFCDATE).
    let dates = [("2026-12-05", "IFCDATE('2026-12-05')")];
    let s_overlay_none = enum_source(&dates, Some(None));
    assert_eq!(
        enumerated_tokens(&pass, Some(&s_overlay_none), &prop(pvt::STRING, "2026-12-05", Some("IfcLabel"))),
        Some((20, vec!["IFCDATE('2026-12-05')".to_string()]))
    );
}

#[test]
fn overlay_prop_mut_data_type_routes_through_collect_and_generate() {
    let run = |ty: u8, data_type: Option<&str>| {
        let src = Source::index(FIXTURE);
        let mut base = BaseSets::new(&src, "IFC4", &[8].into_iter().collect());
        let mut overlay = Overlay::default();
        overlay.set_property(&mut base, 8, "Pset_WallCommon", prop(ty, "EXISTING", data_type)).expect("an ordinary set");
        let mut pass = Pass::new(&src, "IFC4", overlay);
        let collected = collect(&mut pass, &mut base).expect("collect");
        generate(&mut pass, collected).expect("generate");
        pass.generated.into_iter().map(|(_, line)| line).collect::<Vec<_>>().join("\n")
    };

    // Explicit incompatible data_type ("IfcText") on IFCLABEL enum -> single value with IFCTEXT.
    let out_text = run(pvt::STRING, Some("IfcText"));
    assert!(!out_text.contains("IFCPROPERTYENUMERATEDVALUE('Status'"), "{out_text}");
    assert!(out_text.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);"), "{out_text}");

    // Conflicting Label + IfcText -> single IFCTEXT value.
    let out_conflict = run(pvt::LABEL, Some("IfcText"));
    assert!(!out_conflict.contains("IFCPROPERTYENUMERATEDVALUE('Status'"), "{out_conflict}");
    assert!(out_conflict.contains("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);"), "{out_conflict}");

    // Matching Label + IfcLabel and String + IfcLabel -> stay enumerated.
    let out_label = run(pvt::LABEL, Some("IfcLabel"));
    assert!(out_label.contains("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#20);"), "{out_label}");
    let out_str = run(pvt::STRING, Some("IfcLabel"));
    assert!(out_str.contains("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#20);"), "{out_str}");
}
