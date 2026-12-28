// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Neither cache mode can encode an unknown project length unit (#15025).
use ifc_lite_cache::{build_cache, build_cache_to_path, CacheOptions};

#[test]
fn refuse_unreadable_project_before_writing_any_cache_15025() {
    let mm = include_str!("../../processing/tests/fixtures/model_structure_mm.ifc");
    let wide = mm.replace("(#20),#2);", &format!("(#20),#2{});", ",$".repeat(260)));
    let absent = mm.replace("(#20),#2);", "(#20),$);");
    let dir = std::env::temp_dir().join(format!("ifc-length-15025-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let output = dir.join("model.cache");
    std::fs::write(&output, b"previous").unwrap();
    for include_geometry in [false, true] {
        let options = CacheOptions {
            include_geometry,
            ..CacheOptions::default()
        };
        assert!(build_cache(mm.as_bytes(), options).is_ok());
        assert!(build_cache(absent.as_bytes(), options).is_ok());
        let error = build_cache(wide.as_bytes(), options)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("length unit cannot be read") && error.contains("#1"),
            "{error}"
        );
        let disk = build_cache_to_path(wide.as_bytes(), &output, options).unwrap_err();
        assert_eq!(disk.to_string(), error);
        assert_eq!(std::fs::read(&output).unwrap(), b"previous");
    }
    std::fs::remove_file(output).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
