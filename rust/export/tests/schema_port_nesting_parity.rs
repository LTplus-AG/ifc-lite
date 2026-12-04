// SPDX-License-Identifier: MPL-2.0
//! #12560: the vectors the TypeScript twin (`schema-converter-port-nesting.test.ts`) reads too.
use ifc_lite_export::{export_step_with_diagnostics, StepOptions};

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
