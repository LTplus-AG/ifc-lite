// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `docs/api/rust.md` shows the crate-level worked example of `src/lib.rs`.
//! The doctest is the copy that compiles and runs; this holds the page to it,
//! hidden (`# `) lines left out.

mod common;

use common::source_walk::repo_root;

const BEGIN: &str = "<!-- BEGIN worked example: rust/processing/src/lib.rs -->\n```rust\n";
const END: &str = "```\n<!-- END worked example -->";

/// The visible lines of the first fenced example in the crate docs.
fn doctest(lib: &str) -> String {
    let mut lines = lib
        .lines()
        .filter_map(|line| line.strip_prefix("//!"))
        .map(|line| line.strip_prefix(' ').unwrap_or(line))
        .skip_while(|line| *line != "```")
        .skip(1);
    let mut out = String::new();
    for line in lines.by_ref().take_while(|line| *line != "```") {
        if line == "#" || line.starts_with("# ") {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

#[test]
fn the_docs_page_shows_the_compiled_worked_example() {
    let Some(root) = repo_root() else {
        common::refuse_to_skip_in_ci("docs_worked_example");
        eprintln!("skipping: not inside the ifc-lite repository");
        return;
    };
    let lib = std::fs::read_to_string(root.join("rust/processing/src/lib.rs")).unwrap();
    let page = std::fs::read_to_string(root.join("docs/api/rust.md")).unwrap();
    let expected = doctest(&lib);
    assert!(expected.contains("Features::default().model_structure(true)"), "found the worked example:\n{expected}");
    let start = page.find(BEGIN).expect("docs/api/rust.md carries the worked example markers") + BEGIN.len();
    let end = start + page[start..].find(END).expect("closing marker");
    assert_eq!(&page[start..end], expected, "docs/api/rust.md drifted from the doctest in src/lib.rs");
}
