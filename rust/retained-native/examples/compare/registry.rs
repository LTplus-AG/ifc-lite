// SPDX-License-Identifier: MPL-2.0
//! Per-slice coverage ownership. A model belongs to exactly one manifest.
use std::{collections::{BTreeMap, BTreeSet}, path::{Path, PathBuf}};
type Error = Box<dyn std::error::Error>;
const BASE: &str = "tests/manifests/cli-retained-coverage.tsv";
const HEADER: &str = "# SPDX-License-Identifier: MPL-2.0\nmodel\tid\tstatus\tcode\n";
pub fn fragments(root: impl AsRef<Path>, extension: &str) -> Result<Vec<PathBuf>, Error> {
    let root = root.as_ref();
    if !root.exists() { return Ok(Vec::new()); }
    let mut paths = std::fs::read_dir(root)?.map(|e| e.map(|e| e.path())).collect::<Result<Vec<_>, _>>()?;
    paths.retain(|p| p.extension().is_some_and(|e| e == extension)); paths.sort(); Ok(paths)
}
fn rows(text: &str) -> impl Iterator<Item = &str> {
    text.lines().filter(|s| !s.is_empty() && !s.starts_with('#') && !s.starts_with("model\t"))
}
/// Checks (`gate`) or rewrites (`bless`) the coverage manifests under the repository `root`.
pub fn coverage(root: &Path, actual: &[String], bless: bool, gate: bool, violations: &mut Vec<String>) -> Result<(), Error> {
    let slices = root.join("tests/manifests/cli-retained-coverage.d");
    let mut files = vec![root.join(BASE)];
    files.extend(fragments(&slices, "tsv")?);
    let mut owners = BTreeMap::new(); let mut pins = BTreeSet::new(); let mut keys = BTreeSet::new();
    for file in &files {
        for row in rows(&std::fs::read_to_string(file)?) {
            let parts: Vec<_> = row.split('\t').collect();
            if parts.len() != 4 || parts[1].parse::<u32>().is_err() { return Err(format!("invalid coverage row in {}", file.display()).into()); }
            let model = parts[0].to_owned();
            if let Some(previous) = owners.insert(model, file.clone()) { if previous != *file { return Err("model rows span coverage files".into()); } }
            if !keys.insert((parts[0].to_owned(), parts[1].parse::<u32>()?)) { return Err("duplicate coverage model/id".into()); }
            pins.insert(row.to_owned());
        }
    }
    // New models route to the matching slice even before its first blessing.
    for universe in fragments(root.join("tests/fixtures/cli-retained/universe.d"), "txt")? {
        let destination = slices.join(universe.file_stem().ok_or("missing slice name")?).with_extension("tsv");
        for model in std::fs::read_to_string(universe)?.lines().map(str::trim).filter(|s| !s.is_empty() && !s.starts_with('#')) {
            if let Some(owner) = owners.insert(model.to_owned(), destination.clone()) {
                if owner != destination { return Err(format!("model {model} has conflicting slice ownership").into()); }
            }
        }
        if !files.contains(&destination) { files.push(destination); }
    }
    let actual: BTreeSet<_> = actual.iter().cloned().collect();
    if bless {
        let mut outputs: BTreeMap<_, String> = files.into_iter().map(|p| (p, HEADER.to_owned())).collect();
        // The reader above rejects a repeated model/id, so never write one.
        let mut blessed = BTreeSet::new();
        for row in &actual {
            let model = row.split('\t').next().ok_or("empty model")?;
            // As integers, like the reader: `7` and `07` are one product.
            let id: u32 = row.split('\t').nth(1).ok_or("coverage row has no id")?.parse()
                .map_err(|_| format!("coverage row for {model} has no integer id"))?;
            if !blessed.insert((model, id)) { return Err(format!("refusing to bless duplicate coverage {model}:{id}").into()); }
            let owner = owners.get(model).ok_or_else(|| format!("no coverage owner for {model}"))?;
            let output = outputs.get_mut(owner).ok_or("missing owner file")?;
            output.push_str(row); output.push('\n');
        }
        for (path, text) in outputs {
            std::fs::create_dir_all(path.parent().ok_or("coverage parent missing")?)?;
            std::fs::write(path, text)?;
        }
    } else if gate && pins != actual { violations.push("coverage or refusal histogram differs from committed manifests".into()); }
    Ok(())
}
