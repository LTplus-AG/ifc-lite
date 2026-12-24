//! Writes the exports that `export_golden` pins, to compare them before and after a change.
use ifc_lite_export::*;

const FIXTURES: [&str; 8] = [
    "tests/models/ara3d/AC20-FZK-Haus.ifc", "tests/models/ara3d/IfcOpenHouse_IFC4.ifc", "tests/models/ara3d/duplex.ifc",
    "tests/models/landxml/federation/bonsai-topo-control-v1/terrain.ifc", "rust/geometry/tests/fixtures/bath_csg_solid.ifc",
    "rust/geometry/tests/fixtures/mapped_instances_synthetic.ifc",
    "rust/processing/tests/fixtures/issue_2019_wall_two_overlapping_openings.ifc", "rust/export/tests/fixtures/c6_data_model_synthetic.ifc",
];

#[test]
fn dump() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out = std::path::PathBuf::from(std::env::var("DUMP_DIR").unwrap());
    let options = |schema: Option<&str>| StepOptions { schema: schema.map(str::to_string), time_stamp: Some("2026-01-01T00:00:00".into()), ..StepOptions::default() };
    let text = |r: std::io::Result<String>| r.unwrap_or_else(|e| format!("REFUSED: {e}"));
    let all: Vec<_> = FIXTURES.iter().map(|path| {
        let name = path.rsplit('/').next().unwrap().trim_end_matches(".ifc").to_string();
        (name, std::fs::read(root.join(path)).unwrap_or_else(|e| panic!("{path}: {e}")))
    }).collect();
    let merge = |models: &[&(String, Vec<u8>)]| {
        let models: Vec<_> = models.iter().map(|(name, bytes)| MergedModel { content: bytes, id: name.clone(), included: None }).collect();
        export_merged_models(&models, &MergedOptions::default()).0
    };
    for model in &all {
        let (name, bytes) = model;
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_ascii_uppercase();
        let other = if head.contains("'IFC2X3'") { "IFC4" } else { "IFC2X3" };
        std::fs::write(out.join(format!("{name}.step")), text(export_step(bytes, &options(None)))).unwrap();
        std::fs::write(out.join(format!("{name}.other")), text(export_step(bytes, &options(Some(other))))).unwrap();
        std::fs::write(out.join(format!("{name}.merged")), merge(&[model])).unwrap();
    }
    std::fs::write(out.join("pair.merged"), merge(&[&all[0], &all[1]])).unwrap();
}
