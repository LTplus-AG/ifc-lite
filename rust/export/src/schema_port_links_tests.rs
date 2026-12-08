// SPDX-License-Identifier: MPL-2.0
use crate::step::{export_step_with_diagnostics, StepOptions};

const IFC4: &str = include_str!("../tests/fixtures/schema_port_links.ifcdata");

fn convert(data: &str, schema: &str) -> String {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
    export_step_with_diagnostics(
        source.as_bytes(),
        &StepOptions {
            schema: Some(schema.into()),
            ..StepOptions::default()
        },
    )
    .unwrap()
    .0
}

fn connections(out: &str) -> Vec<&str> {
    out.lines()
        .filter(|l| l.contains("=IFCRELCONNECTSPORTTOELEMENT("))
        .collect()
}

fn nestings(out: &str) -> Vec<&str> {
    out.lines()
        .filter(|l| l.contains("=IFCRELNESTS("))
        .collect()
}

#[test]
fn connects_each_port_nested_under_an_element_on_a_downgrade() {
    let out = convert(IFC4, "IFC2X3");
    let rels = connections(&out);
    assert_eq!(rels.len(), 2, "{out}");
    assert!(rels[0].ends_with(",'NestedPorts','Supply and return',#3,#2);"), "{}", rels[0]);
    assert!(rels[1].ends_with(",'NestedPorts','Supply and return',#4,#2);"), "{}", rels[1]);
    assert_eq!(
        nestings(&out),
        vec!["#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));"],
        "{out}"
    );
}

#[test]
fn skips_a_connected_port_and_other_target_schemas() {
    let connected = IFC4.replace(
        "#8=",
        "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=",
    );
    assert_eq!(connections(&convert(&connected, "IFC2X3")).len(), 2);
    assert_eq!(connections(&convert(&connected, "IFC4X3")).len(), 1);
}

#[test]
fn connects_only_port_in_the_filtered_nesting_12587() {
    let source = format!("DATA;\n{IFC4}\nENDSEC;");
    let mut ids = 100..;
    let ports = super::PortLinks::scan(source.as_bytes(), &|_, _| true, &mut || ids.next());
    // Native export scans bytes directly. Exercise the rewrite boundary with the equivalent narrowed record.
    let mut diagnostics = crate::schema_structural_diagnostics::StructuralDiagnostics::default();
    diagnostics.ports = ports;
    let args = crate::step_slot::split_top_level_args("'0ZvctVUKr0kugbFTf53O9L',$,'NestedPorts','Supply and return',#2,(#4)").unwrap();
    let (body, dropped) = diagnostics.rewrite(5, "IFCRELNESTS", &args).unwrap();
    assert!(body.is_empty());
    assert_eq!(dropped, 0);
    let connections = diagnostics.added();
    assert_eq!(connections.len(), 1);
    assert!(connections[0].ends_with(",'NestedPorts','Supply and return',#4,#2);"));
    assert!(diagnostics.warnings().is_empty());
}

fn rewrite_nestings(links: &mut super::PortLinks, source: &str) {
    let mut scanner = ifc_lite_core::EntityScanner::new(source.as_bytes());
    while let Some((id, ty, start, end)) = scanner.next_entity() {
        if ty == "IFCRELNESTS" {
            let args = crate::schema_structural_varying::record(source.as_bytes(), start, end).unwrap();
            links.rewrite(id, &args);
        }
    }
}

/// `planned` where the first record spelled `#id=` before `marker` is discarded, as the writer does for a duplicate id.
fn planned_discarding(data: &str, id: u32, marker: &str) -> usize {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
    let cut = source.find(marker).unwrap();
    let mut next = 100;
    let mut links = super::PortLinks::scan(
        source.as_bytes(),
        &|i, start| !(i == id && start < cut),
        &mut || {
            next += 1;
            Some(next)
        },
    );
    rewrite_nestings(&mut links, &source);
    links.added().len()
}

/// The connections `scan` plans for `data`, written as each nesting is. Called on the scan itself: a
/// withheld-type record cannot be converted whole, so no full export reaches this path with one.
fn planned_lines(data: &str) -> Vec<String> {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
    let mut next = 100;
    let mut links = super::PortLinks::scan(source.as_bytes(), &|_, _| true, &mut || {
        next += 1;
        Some(next)
    });
    rewrite_nestings(&mut links, &source);
    links.added()
}

fn planned(data: &str) -> usize {
    planned_lines(data).len()
}

/// Twin of the TypeScript behaviour: a nesting naming a withheld id (an
/// `IfcStructuralLoadConfiguration`) is refused and does NOT claim its ports,
/// so a later eligible nesting can still connect them.
#[test]
fn skips_a_nesting_that_names_a_withheld_id() {
    let config = "#20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);\n";
    assert_eq!(planned(&format!("{config}{IFC4}")), 2);
    // Withheld among the related objects: the refused nesting itself emits nothing.
    assert_eq!(
        planned(&format!(
            "{config}{}",
            IFC4.replace("(#3,#4));", "(#3,#4,#20));")
        )),
        0
    );
    // Withheld as the host: not an element, so nothing either way.
    assert_eq!(
        planned(&format!(
            "{config}{}",
            IFC4.replace("$,#2,(#3,#4));", "$,#20,(#3,#4));")
        )),
        0
    );
    // The refused nesting #5 must NOT reserve port #3, so later eligible nesting #9 connects #3.
    let later_eligible = format!(
        "{config}{}\n#9=IFCRELNESTS('7ZvctVUKr0kugbFTf53O9L',$,$,$,#2,(#3));",
        IFC4.replace("(#3,#4));", "(#3,#4,#20));")
    );
    let added = planned_lines(&later_eligible);
    assert_eq!(added.len(), 1, "{added:?}");
    assert!(added[0].ends_with(",$,$,#3,#2);"), "{}", added[0]);
}

/// A source connection naming a withheld id becomes an `IFCPROXY`, so it must NOT
/// reserve its port and suppress an eligible nesting's replacement connection.
#[test]
fn skips_port_reservation_for_source_connection_naming_a_withheld_id() {
    let config = "#20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);\n";
    let proxied_conn = format!(
        "{config}{IFC4}\n#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',#20,$,$,#3,#2);"
    );
    let added = planned_lines(&proxied_conn);
    assert_eq!(added.len(), 2, "{added:?}");
    assert!(added.iter().any(|l| l.ends_with(",#3,#2);")), "{added:?}");
    assert!(added.iter().any(|l| l.ends_with(",#4,#2);")), "{added:?}");
    // Control: a surviving source connection (no withheld id) still suppresses a duplicate for #3.
    let surviving_conn = format!(
        "{config}{IFC4}\n#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);"
    );
    let surviving_added = planned_lines(&surviving_conn);
    assert_eq!(surviving_added.len(), 1, "{surviving_added:?}");
    assert!(surviving_added[0].ends_with(",#4,#2);"), "{surviving_added:?}");
}

/// A withheld-type record the writer discards (an earlier duplicate of a retained port's id) must not
/// suppress the nesting that names the port.
#[test]
fn a_discarded_withheld_duplicate_does_not_suppress_the_nesting() {
    let data = format!("#3=IFCMATERIALPROFILE($,$,$,$,$,$);\n{IFC4}");
    assert_eq!(planned_discarding(&data, 3, "#3=IFCDISTRIBUTIONPORT"), 2);
    // Retained, the same record does suppress it.
    assert_eq!(planned(&data), 0);
}

/// #12559: a host the IFC2X3 output writes as an `IFCPROXY` is not an `IfcElement` there: no connection.
#[test]
fn skips_a_host_that_becomes_a_proxy() {
    let feature = IFC4.replace(
        "#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);",
        "#2=IFCSURFACEFEATURE('1YvctVUKr0kugbFTf53O9L',$,'Feature',$,$,$,$,$,$);",
    );
    assert_eq!(planned(&feature), 0);
    // Control: a renamed host that stays an element (IfcDuctFitting -> IfcFlowFitting) still links.
    assert_eq!(planned(IFC4), 2);
}

/// An id space with room for one more id cannot link a nesting of two ports: it gets neither.
#[test]
fn an_exhausted_id_space_leaves_no_nesting_half_linked() {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{IFC4}\nENDSEC;END-ISO-10303-21;");
    let mut spent = 0u32;
    let mut links = super::PortLinks::scan(source.as_bytes(), &|_, _| true, &mut || {
        spent += 1;
        (spent <= 1).then_some(100 + spent)
    });
    rewrite_nestings(&mut links, &source);
    assert!(links.added().is_empty());
}
