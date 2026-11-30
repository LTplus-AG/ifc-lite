// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `docs/api/rust.md` shows the crate's worked example. Its compiled copy is
//! `src/worked_example.md`, which `src/lib.rs` includes as crate docs, so
//! `cargo test --doc` builds and runs it. This holds the page to that file,
//! hidden (`# `) lines left out. Both are Markdown: no Rust source is read.

mod common;

use common::source_walk::repo_root;

const BEGIN: &str = "<!-- BEGIN worked example: rust/processing/src/worked_example.md -->\n```rust\n";
const END: &str = "```\n<!-- END worked example -->";

/// The visible lines of the first fenced example.
fn visible_example(markdown: &str) -> String {
    let mut lines = markdown.lines().skip_while(|line| *line != "```").skip(1);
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
    let example = std::fs::read_to_string(root.join("rust/processing/src/worked_example.md")).unwrap();
    let page = std::fs::read_to_string(root.join("docs/api/rust.md")).unwrap();
    let expected = visible_example(&example);
    assert!(expected.contains("Features::default().model_structure(true)"), "found the worked example:\n{expected}");
    let start = page.find(BEGIN).expect("docs/api/rust.md carries the worked example markers") + BEGIN.len();
    let end = start + page[start..].find(END).expect("closing marker");
    assert_eq!(&page[start..end], expected, "docs/api/rust.md drifted from src/worked_example.md");
}
