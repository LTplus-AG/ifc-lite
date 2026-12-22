// SPDX-License-Identifier: MPL-2.0
//! The lexical spelling a registered fixture is keyed by. A manifest or universe
//! line may name the same file as `./a/b.ifc`, `a/./b.ifc`, `a//b.ifc`, `a\b.ifc`
//! or an absolute path; every spelling must reach the same preregistered row.

/// `/`-separated components with empty and `.` components dropped and `..` folded
/// lexically (never past the start). A leading `/` is dropped too: callers match a
/// registered relative path against the canonical path or its whole-component suffix.
pub fn canonical(path: &str) -> String {
    let path = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => { parts.pop(); }
            _ => parts.push(part),
        }
    }
    parts.join("/")
}

/// Whether `model` names the registered relative `fixture`, on whole components.
pub fn names(model: &str, fixture: &str) -> bool {
    let (model, fixture) = (canonical(model), canonical(fixture));
    model == fixture || model.ends_with(&format!("/{fixture}"))
}
