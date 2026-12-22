// SPDX-License-Identifier: MPL-2.0
use std::{collections::BTreeSet, path::{Path, PathBuf}};
// Each harness module is also compiled on its own by integration tests, so the
// shared helper is declared here rather than once at the example root.
#[allow(clippy::duplicate_mod)]
#[path = "strict_json.rs"]
mod strict_json;
pub struct Options {
    pub worker: PathBuf,
    pub out: PathBuf,
    pub models: Vec<PathBuf>,
    pub gate: bool,
    pub bless: bool,
    /// The committed universe, whose every preregistered authority must be compared.
    pub committed: bool,
}
pub fn options() -> Result<Options, Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (mut worker, mut out, mut manifest) = (None, None, None);
    let (mut committed, mut gate, mut bless) = (false, false, false);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--worker" => worker = Some(PathBuf::from(args.next().ok_or("--worker needs a path")?)),
            "--out" => out = Some(PathBuf::from(args.next().ok_or("--out needs a path")?)),
            "--manifest" => {
                manifest = Some(PathBuf::from(args.next().ok_or("--manifest needs a path")?))
            }
            "--committed" => committed = true,
            "--gate" => gate = true,
            "--bless" => bless = true,
            _ => return Err(format!("unknown argument {arg}").into()),
        }
    }
    modes(committed, manifest.is_some(), gate, bless, std::env::var_os("CI").is_some())?;
    let models: BTreeSet<PathBuf> = if let Some(path) = manifest {
        parse_manifest(&std::fs::read(&path)?, path.parent().ok_or("manifest has no parent")?)?
    } else {
        committed_models(Path::new("."))?.into_iter().map(PathBuf::from).collect()
    };
    Ok(Options {
        worker: worker.ok_or("--worker required")?,
        out: out.ok_or("--out required")?,
        models: models.into_iter().collect(),
        gate,
        bless,
        committed,
    })
}
/// Mode combinations the comparison can honour.
pub fn modes(committed: bool, manifest: bool, gate: bool, bless: bool, ci: bool) -> Result<(), &'static str> {
    if committed == manifest {
        return Err("choose exactly one of --committed or --manifest");
    }
    if bless && ci {
        return Err("--bless is forbidden in CI");
    }
    if bless && !committed {
        return Err("only committed coverage may be blessed");
    }
    // The coverage gate compares against every committed slice, so a manifest
    // shard could never pass it: reject the run instead of failing it later.
    if gate && !committed {
        return Err("--gate needs --committed; judge a --manifest run's summary.json");
    }
    Ok(())
}
/// A manifest file's models. A repeated key (a second `path` in one entry, a second
/// top-level `files`) would silently replace the first, dropping a fixture: reject it.
pub fn parse_manifest(bytes: &[u8], parent: &Path) -> Result<BTreeSet<PathBuf>, Box<dyn std::error::Error>> {
    manifest_models(&strict_json::parse(bytes).map_err(|e| format!("malformed manifest: {e}"))?, parent)
}
/// The `.ifc` models a fixture manifest lists. An entry without a path is a
/// malformed manifest, never a model silently left out of the comparison.
pub fn manifest_models(json: &serde_json::Value, parent: &Path) -> Result<BTreeSet<PathBuf>, Box<dyn std::error::Error>> {
    let mut models = BTreeSet::new();
    for (index, file) in json["files"].as_array().ok_or("manifest files missing")?.iter().enumerate() {
        let path = file["path"].as_str().ok_or_else(|| format!("manifest file {index} has no string path"))?;
        if path.to_ascii_lowercase().ends_with(".ifc") { models.insert(parent.join(path)); }
    }
    if models.is_empty() { return Err("manifest lists no .ifc model".into()); }
    Ok(models)
}
pub fn base_models() -> [&'static str; 15] {
    [
        "rust/processing/tests/fixtures/issue_2019_wall_two_overlapping_openings.ifc",
        "rust/processing/tests/fixtures/issue_3641_voiding_trap.ifc",
        "tests/fixtures/synthetic-retained/f-c-extrusion.ifc",
        "tests/fixtures/synthetic-retained/f-c-brep.ifc",
        "tests/fixtures/synthetic-retained/f-a-curved.ifc",
        "tests/fixtures/synthetic-retained/f-b-mapped.ifc",
        "tests/fixtures/synthetic-retained/f-e-mapped-booleans.ifc",
        "tests/fixtures/cli-retained/layered-wall.ifc",
        "rust/geometry/tests/fixtures/mapped_instances_synthetic.ifc",
        "rust/geometry/tests/fixtures/mapped_instances_multi_item.ifc",
        "rust/geometry/tests/fixtures/mapped_instances_site_rotated.ifc",
        "rust/geometry/tests/fixtures/swept_disk_trimmed_line.ifc",
        "rust/geometry/tests/fixtures/issue_1985_scaled_kinds.ifc",
        "rust/geometry/tests/fixtures/issue_098_wall_W.ifc",
        "rust/geometry/tests/fixtures/bath_csg_solid.ifc",
    ]
}
/// The committed universe under the repository `root`. A missing slice directory
/// means `root` is not the repository (a run from another directory), never an
/// empty universe holding only the base models.
pub fn committed_models(root: &Path) -> Result<Vec<String>, Box<dyn std::error::Error>> {
    let mut models: BTreeSet<String> = base_models().into_iter().map(String::from).collect();
    let universe = root.join("tests/fixtures/cli-retained/universe.d");
    if !universe.is_dir() {
        return Err(format!("{} is missing; run from the repository root", universe.display()).into());
    }
    for path in super::registry::fragments(universe, "txt")? {
        for line in std::fs::read_to_string(path)?.lines().map(str::trim).filter(|s| !s.is_empty() && !s.starts_with('#')) {
            if !models.insert(line.to_owned()) { return Err(format!("duplicate universe model {line}").into()); }
        }
    }
    Ok(models.into_iter().collect())
}
