// SPDX-License-Identifier: MPL-2.0
//! #12560: the vectors the TypeScript twin (`schema-converter-port-nesting.test.ts`) reads too.
use ifc_lite_export::{export_step_with_diagnostics, PropMutation, StepOptions};

/// The message `schema_port_nesting::METADATA_LOST` and the TypeScript `PORT_NESTING_METADATA_LOST` carry.
const METADATA_LOST: &str = "IfcRelConnectsPortToElement OwnerHistory, Name or Description differing from the element's first connection is not carried by its IfcRelNests";

#[derive(serde::Deserialize)]
struct Vectors {
    source: String,
    #[serde(rename = "expectedNests")]
    nests: Vec<String>,
    #[serde(rename = "expectedConnections")]
    connections: Vec<String>,
}

fn convert(data: &str, schema: &str) -> String {
    let input = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n"
    );
    let options = StepOptions {
        schema: Some(schema.into()),
        ..Default::default()
    };
    export_step_with_diagnostics(input.as_bytes(), &options)
        .unwrap()
        .0
}

fn convert_with_warnings(data: &str, schema: &str) -> (String, Vec<String>) {
    let input = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n"
    );
    let options = StepOptions {
        schema: Some(schema.into()),
        ..Default::default()
    };
    let (out, _, warnings) = export_step_with_diagnostics(input.as_bytes(), &options).unwrap();
    (out, warnings)
}

fn records<'a>(out: &'a str, ty: &str) -> Vec<&'a str> {
    out.lines()
        .filter(|l| l.contains(&format!("={ty}(")))
        .collect()
}

#[test]
fn ifc2x3_port_connections_to_non_distribution_elements_become_nestings_12560() {
    let v: Vectors =
        serde_json::from_str(include_str!("fixtures/schema_port_nesting_vectors.json")).unwrap();
    for schema in ["IFC4", "IFC4X3"] {
        let out = convert(&v.source, schema);
        assert_eq!(records(&out, "IFCRELNESTS"), v.nests, "{schema}: {out}");
        assert_eq!(
            records(&out, "IFCRELCONNECTSPORTTOELEMENT"),
            v.connections,
            "{schema}: {out}"
        );
    }
}

#[test]
fn distribution_elements_only_leave_connections_alone_12560() {
    let v: Vectors =
        serde_json::from_str(include_str!("fixtures/schema_port_nesting_vectors.json")).unwrap();
    let only: Vec<&str> = v
        .source
        .lines()
        .filter(|l| {
            !["#10=", "#11=", "#12=", "#15=", "#17=", "#18=", "#21="]
                .iter()
                .any(|p| l.starts_with(p))
        })
        .collect();
    let out = convert(&only.join("\n"), "IFC4");
    assert!(records(&out, "IFCRELNESTS").is_empty(), "{out}");
    assert_eq!(
        records(&out, "IFCRELCONNECTSPORTTOELEMENT").len(),
        2,
        "{out}"
    );
}

#[test]
fn a_port_keeps_its_first_connection_only_12560() {
    let v: Vectors =
        serde_json::from_str(include_str!("fixtures/schema_port_nesting_vectors.json")).unwrap();
    let out = convert(&v.source, "IFC4");
    // #18 repeats #15's port on the same proxy; #21 attaches #20's port to a
    // proxy after a distribution element claimed it.
    assert!(!out.contains("\n#18=") && !out.contains("\n#21="), "{out}");
    assert_eq!(records(&out, "IFCRELNESTS").len(), 1, "{out}");
}

#[test]
fn port_nesting_lists_ports_in_connection_id_order_and_reports_lost_metadata_12560() {
    // Twin of the TypeScript test of the same name: the later connection (#31) is written first in the file.
    let data = "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);\n\
        #11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);\n\
        #12=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);\n\
        #31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'Second',$,#11,#10);\n\
        #30=IFCRELCONNECTSPORTTOELEMENT('4YvctVUKr0kugbFTf53O9L',$,'First',$,#12,#10);";
    let (out, warnings) = convert_with_warnings(data, "IFC4");
    let nests = records(&out, "IFCRELNESTS");
    assert_eq!(nests.len(), 1, "{out}");
    assert!(
        nests[0].starts_with("#30=IFCRELNESTS('")
            && nests[0].ends_with(",$,'First',$,#10,(#12,#11));"),
        "{}",
        nests[0]
    );
    let expected = format!(
        "1 structural conversion record(s): {} (#9668).",
        METADATA_LOST
    );
    assert_eq!(warnings, [expected]);
    let (_, same) = convert_with_warnings(&data.replace("'Second'", "'First'"), "IFC4");
    assert!(!same.iter().any(|w| w.contains(METADATA_LOST)), "{same:?}");
}

#[test]
fn port_nesting_reports_a_repeated_port_claim_and_ignores_step_trivia_12560() {
    // Twin of the TypeScript test of the same name.
    let head = "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);\n\
        #11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);\n\
        #12=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);\n\
        #30=IFCRELCONNECTSPORTTOELEMENT('4YvctVUKr0kugbFTf53O9L',$,'First',$,#11,#10);\n";
    let lost = |more: &str| -> Vec<String> {
        let (out, warnings) = convert_with_warnings(&format!("{head}{more}"), "IFC4");
        assert_eq!(records(&out, "IFCRELNESTS").len(), 1, "{out}");
        warnings
            .into_iter()
            .filter(|w| w.contains(METADATA_LOST))
            .collect()
    };
    let expected = format!("1 structural conversion record(s): {METADATA_LOST} (#9668).");
    // The same port on the same proxy again, with a Name of its own: the nesting keeps 'First', so it is a loss.
    assert_eq!(
        lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'Other',$,#11,#10);"),
        [expected]
    );
    // The same metadata, a comment or whitespace apart, loses nothing: on a repeated claim and on an absorbed port alike.
    assert!(lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',/*c*/$,'First' /* d */,$ ,#11,#10);").is_empty());
    assert!(lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$/*c*/,/* d */'First',$,#12,#10);").is_empty());
    // A comment-looking text inside a string literal is a value, not trivia.
    assert_eq!(
        lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'First/**/',$,#12,#10);")
            .len(),
        1
    );
}

#[test]
fn port_nesting_reports_a_dropped_claim_on_another_proxy_12560() {
    // Twin of the TypeScript test 'reports the metadata a dropped claim of a port held by ANOTHER element carries'.
    let data = "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'ProxyA',$,$,$,$,$,$);\n\
        #20=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9M',$,'ProxyB',$,$,$,$,$,$);\n\
        #11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);\n\
        #21=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);\n\
        #30=IFCRELCONNECTSPORTTOELEMENT('4YvctVUKr0kugbFTf53O9L',$,'Claimant',$,#11,#10);\n\
        #31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'First',$,#21,#20);\n\
        #32=IFCRELCONNECTSPORTTOELEMENT('6YvctVUKr0kugbFTf53O9L',$,'Other',$,#11,#20);\n";
    let (out, warnings) = convert_with_warnings(data, "IFC4");
    assert_eq!(records(&out, "IFCRELNESTS").len(), 2, "{out}");
    assert!(
        records(&out, "IFCRELCONNECTSPORTTOELEMENT").is_empty(),
        "{out}"
    );
    let expected = format!("1 structural conversion record(s): {METADATA_LOST} (#9668).");
    let lost: Vec<&String> = warnings
        .iter()
        .filter(|w| w.contains(METADATA_LOST))
        .collect();
    assert_eq!(lost, [&expected]);
    let (_, same) = convert_with_warnings(&data.replace("'Other'", "'First'"), "IFC4");
    assert!(!same.iter().any(|w| w.contains(METADATA_LOST)), "{same:?}");
}

#[test]
fn port_nesting_refuses_property_mutations_on_consumed_connections_12560() {
    let data = "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);\n\
        #11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);\n\
        #12=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);\n\
        #20=IFCDISTRIBUTIONELEMENT('4YvctVUKr0kugbFTf53O9L',$,'Dist',$,$,$,$,$);\n\
        #21=IFCDISTRIBUTIONPORT('5YvctVUKr0kugbFTf53O9L',$,'C',$,$,$,$);\n\
        #30=IFCRELCONNECTSPORTTOELEMENT('6YvctVUKr0kugbFTf53O9L',$,'First',$,#11,#10);\n\
        #31=IFCRELCONNECTSPORTTOELEMENT('7YvctVUKr0kugbFTf53O9L',$,'First',$,#12,#10);\n\
        #32=IFCRELCONNECTSPORTTOELEMENT('8YvctVUKr0kugbFTf53O9L',$,'First',$,#11,#20);\n\
        #35=IFCRELCONNECTSPORTTOELEMENT('9YvctVUKr0kugbFTf53O9L',$,'Keep',$,#21,#20);";
    let input = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n"
    );
    let prop = |express_id: u32, name: &str| PropMutation {
        express_id,
        pset_name: format!("Pset_{express_id}"),
        prop_name: name.into(),
        value: "IFCLABEL('v')".into(),
    };
    let options = StepOptions {
        schema: Some("IFC4".into()),
        property_mutations: vec![
            prop(10, "Proxy"),
            prop(31, "Absorbed"),
            prop(32, "DuplicateClaim"),
            prop(20, "Distribution"),
        ],
        ..Default::default()
    };
    let (out, stats, _) = export_step_with_diagnostics(input.as_bytes(), &options).unwrap();
    // #31 (absorbed into #30's IfcRelNests) and #32 (duplicate port claim) are not written.
    assert_eq!(stats.property_mutations_refused, 2, "{out}");
    assert!(out.lines().any(|l| l.starts_with("#30=IFCRELNESTS(")), "{out}");
    assert!(out.lines().any(|l| l.starts_with("#35=IFCRELCONNECTSPORTTOELEMENT(")), "{out}");
    assert!(!out.lines().any(|l| l.starts_with("#31=") || l.starts_with("#32=")), "{out}");
    let defs = records(&out, "IFCRELDEFINESBYPROPERTIES");
    assert_eq!(defs.len(), 2, "{out}");
    assert!(defs.iter().any(|l| l.contains("(#10),")), "{out}");
    assert!(defs.iter().any(|l| l.contains("(#20),")), "{out}");
    assert!(!defs.iter().any(|l| l.contains("(#31),") || l.contains("(#32),")), "{out}");
}

#[test]
fn port_nesting_ignores_step_trivia_in_lead_global_id_12560() {
    // Twin of the TypeScript test 'derives the same nesting GlobalId regardless of STEP trivia around the lead connection GlobalId'.
    let nest_for = |guid_slot: &str| {
        let data = format!(
            "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);\n\
             #11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);\n\
             #30=IFCRELCONNECTSPORTTOELEMENT({guid_slot},$,'First',$,#11,#10);"
        );
        let out = convert(&data, "IFC4");
        records(&out, "IFCRELNESTS")
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let plain = nest_for("'4YvctVUKr0kugbFTf53O9L'");
    assert_eq!(plain.len(), 1);
    assert_eq!(nest_for("'4YvctVUKr0kugbFTf53O9L'/*c*/"), plain);
    assert_eq!(nest_for("/*c*/'4YvctVUKr0kugbFTf53O9L'"), plain);
    assert_eq!(nest_for("/*a*/ '4YvctVUKr0kugbFTf53O9L' /*b*/"), plain);
}
