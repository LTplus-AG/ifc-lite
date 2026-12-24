//! Writes the exports of one fixture, to compare them before and after a change.
use ifc_lite_export::*;

#[test]
fn dump() {
    let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/c6_data_model_synthetic.ifc")).unwrap();
    let out = std::path::PathBuf::from(std::env::var("DUMP_DIR").unwrap());
    let options = |schema: Option<&str>| StepOptions { schema: schema.map(str::to_string), time_stamp: Some("2026-01-01T00:00:00".into()), ..StepOptions::default() };
    let text = |r: Result<String, _>| r.unwrap_or_else(|e: std::io::Error| format!("REFUSED: {e}"));
    std::fs::write(out.join("step"), text(export_step(&bytes, &options(None)))).unwrap();
    std::fs::write(out.join("to-ifc2x3"), text(export_step(&bytes, &options(Some("IFC2X3"))))).unwrap();
    let model = MergedModel { content: &bytes, id: "c6_data_model_synthetic".to_string(), included: None };
    std::fs::write(out.join("merged"), export_merged_models(&[model], &MergedOptions::default()).0).unwrap();
}
