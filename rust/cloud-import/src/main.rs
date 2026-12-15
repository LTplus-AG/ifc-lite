/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
use ifc_lite_cloud_import::{write, Snapshot, OUTPUT_LIMIT_ERROR};
use serde::Deserialize;
use std::{collections::BTreeMap, fs, io::{BufWriter, Read}, path::Path};

#[derive(Deserialize)]
struct Input {
    #[serde(flatten)]
    snapshot: Snapshot,
    blobs: BTreeMap<String, String>,
}
fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.len() != 3 { return Err("Expected manifest, output path, and output byte limit".into()); }
    let max_output_bytes = args[2].to_str().and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0).ok_or("Invalid output byte limit")?;
    let manifest = Path::new(&args[0]);
    let mut bytes = Vec::new();
    fs::File::open(manifest).map_err(|_| "Could not open snapshot manifest")?.take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes).map_err(|_| "Could not read snapshot manifest")?;
    if bytes.len() > 64 * 1024 * 1024 { return Err("Snapshot manifest exceeds limit".into()); }
    let input: Input = serde_json::from_slice(&bytes).map_err(|_| "Invalid snapshot manifest")?;
    let directory = manifest.parent().ok_or("Missing snapshot directory")?;
    let mut blobs = BTreeMap::new();
    let mut total = 0;
    for (id, name) in input.blobs {
        if name.is_empty() || name.contains(['/', '\\']) || name == "." || name == ".." { return Err("Invalid blob filename".into()); }
        let mut blob = Vec::new();
        fs::File::open(directory.join(name)).map_err(|_| "Could not open snapshot blob")?.take(512 * 1024 * 1024 + 1)
            .read_to_end(&mut blob).map_err(|_| "Could not read snapshot blob")?;
        total += blob.len();
        if total > 512 * 1024 * 1024 { return Err("Snapshot blobs exceed limit".into()); }
        blobs.insert(id, blob);
    }
    let file = fs::File::create(&args[1]).map_err(|_| "Could not create Forma artifact")?;
    write(&input.snapshot, &blobs, BufWriter::new(file), max_output_bytes)
}
fn main() {
    if let Err(error) = run() {
        // Source payloads and filesystem paths never enter production logs.
        eprintln!("Forma snapshot conversion failed");
        std::process::exit(if error == OUTPUT_LIMIT_ERROR { 2 } else { 1 });
    }
}
