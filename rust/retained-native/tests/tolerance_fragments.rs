// SPDX-License-Identifier: MPL-2.0
#[path = "../examples/compare/tolerances.rs"]
mod tolerances;
use serde_json::json;

// #7955: exercise the same disk loader as the comparison harness, without an engine.
#[test]
fn slice_keys_merge_and_duplicate_keys_name_both_owners() {
    let root = std::env::temp_dir().join(format!("ifc-tolerances-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) { std::fs::remove_dir_all(&self.0).unwrap(); }
    }
    let _cleanup = Cleanup(root.clone());
    std::fs::write(root.join("tolerances.json"), r#"{"base":{"absolute":0.001}}"#).unwrap();
    assert_eq!(tolerances::load(&root).unwrap(), json!({"base":{"absolute":0.001}}));
    let fragments = root.join("tolerances.d");
    std::fs::create_dir(&fragments).unwrap();
    std::fs::write(fragments.join("a.json"), r#"{"slice":false}"#).unwrap();
    std::fs::write(fragments.join("b.json"), r#"{"other":null}"#).unwrap();
    assert_eq!(tolerances::load(&root).unwrap(), json!({"base":{"absolute":0.001},"slice":false,"other":null}));
    for (value, owner) in [(r#"{"base":{"relative":1}}"#, "tolerances.json"), (r#"{"slice":false}"#, "a.json")] {
        std::fs::write(fragments.join("b.json"), value).unwrap();
        let error = tolerances::load(&root).unwrap_err().to_string();
        assert!(error.contains(owner) && error.contains("b.json") && error.contains("Duplicate tolerance"), "{error}");
    }
    std::fs::write(fragments.join("b.json"), "[]").unwrap();
    assert!(tolerances::load(&root).unwrap_err().to_string().contains("expected a tolerance object"));
    assert_eq!(tolerances::registered().unwrap()["nativeWasmVolumeRelative"], json!(1e-9));
}

// #14048: `serde_json::Value` keeps the last of a repeated key, so one file could
// silently redefine its own tolerance. Every depth must name a key once.
#[test]
fn a_key_repeated_within_one_file_is_rejected_14048() {
    let root = std::env::temp_dir().join(format!("ifc-tolerances-repeat-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) { std::fs::remove_dir_all(&self.0).unwrap(); }
    }
    let _cleanup = Cleanup(root.clone());
    for text in [r#"{"base":1,"base":2}"#, r#"{"base":{"linear":1,"linear":2}}"#, r#"{"base":[{"a":1,"a":1}]}"#] {
        std::fs::write(root.join("tolerances.json"), text).unwrap();
        let error = tolerances::load(&root).unwrap_err().to_string();
        assert!(error.contains("Duplicate tolerance key") && error.contains("tolerances.json"), "{text}: {error}");
    }
    std::fs::write(root.join("tolerances.json"), r#"{"base":{"linear":1,"curved":[1,2.5,null,"x",true]}}"#).unwrap();
    assert_eq!(tolerances::load(&root).unwrap(), json!({"base":{"linear":1,"curved":[1,2.5,null,"x",true]}}));
}
