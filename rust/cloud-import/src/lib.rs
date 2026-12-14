/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
mod meshes;
mod output;
use nalgebra::Matrix4;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::{BTreeMap, HashSet}, io::Write};

pub type Result<T> = std::result::Result<T, String>;
pub const OUTPUT_LIMIT_ERROR: &str = "Forma artifact exceeds the configured output limit";
const MAX_OCCURRENCES: usize = 100_000;
const MAX_DEPTH: usize = 256;
const MAX_POINTS: usize = 10_000_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub revision_id: String,
    pub elements: BTreeMap<String, Element>,
    pub site: Value,
}
#[derive(Deserialize)]
pub struct Element {
    pub urn: String,
    #[serde(default)]
    pub properties: Value,
    #[serde(default)]
    pub metadata: Value,
    #[serde(default)]
    pub representations: BTreeMap<String, Value>,
    #[serde(default)]
    pub children: Vec<Child>,
}
#[derive(Deserialize)]
pub struct Child {
    pub key: String,
    pub urn: String,
    pub transform: Option<[f64; 16]>,
}

pub fn matrix(values: Option<[f64; 16]>) -> Result<Matrix4<f64>> {
    let m = values.map(|v| Matrix4::from_column_slice(&v)).unwrap_or_else(Matrix4::identity);
    if !m.iter().all(|v| v.is_finite()) || m[(3, 0)] != 0.0 || m[(3, 1)] != 0.0
        || m[(3, 2)] != 0.0 || m[(3, 3)] != 1.0 || m.fixed_view::<3, 3>(0, 0).determinant().abs() < 1e-12 {
        return Err("Invalid or singular affine transform".into());
    }
    Ok(m)
}

enum Task {
    Enter { urn: String, path: String, transform: Matrix4<f64> },
    Exit(String),
}

fn reserve_output(reserved: &mut u64, source_bytes: u64, path: &str, limit: u64) -> Result<()> {
    let amount = source_bytes.checked_add(path.len() as u64).ok_or(OUTPUT_LIMIT_ERROR)?;
    *reserved = reserved.checked_add(amount).ok_or(OUTPUT_LIMIT_ERROR)?;
    if *reserved > limit { return Err(OUTPUT_LIMIT_ERROR.into()); }
    Ok(())
}

/// Immutable URNs cache source data; occurrence paths preserve repeated instances.
/// Source payloads are budgeted before queueing, and IFCX records stream to `writer`.
pub fn write<W: Write>(snapshot: &Snapshot, blobs: &BTreeMap<String, Vec<u8>>, writer: W, max_output_bytes: u64) -> Result<()> {
    let source_bytes: BTreeMap<_, _> = snapshot.elements.iter()
        .map(|(urn, element)| output::element_output_floor(element).map(|bytes| (urn.as_str(), bytes)))
        .collect::<Result<_>>()?;
    let root_bytes = (*source_bytes.get(snapshot.revision_id.as_str()).ok_or("Missing referenced Forma element")?)
        .checked_add(output::value_output_floor(&snapshot.site)?).ok_or(OUTPUT_LIMIT_ERROR)?;
    let mut reserved = 0;
    reserve_output(&mut reserved, root_bytes, "forma", max_output_bytes)?;

    let mut stack = vec![Task::Enter { urn: snapshot.revision_id.clone(), path: "forma".into(), transform: Matrix4::identity() }];
    let mut queued_occurrences = 1;
    let mut ancestors = HashSet::new();
    let mut occurrence_count = 0;
    let mut record_count = 0;
    let mut point_count = 0;
    let mut mesh_count = 0;
    let mut output = output::ArtifactWriter::new(writer, max_output_bytes, snapshot)?;
    while let Some(task) = stack.pop() {
        let (urn, path, transform) = match task {
            Task::Enter { urn, path, transform } => (urn, path, transform),
            Task::Exit(urn) => {
                ancestors.remove(&urn);
                continue;
            }
        };
        queued_occurrences -= 1;
        if occurrence_count >= MAX_OCCURRENCES || ancestors.len() >= MAX_DEPTH {
            return Err("Forma hierarchy exceeds the occurrence/depth limit".into());
        }
        if !ancestors.insert(urn.clone()) { return Err("Cycle in Forma element hierarchy".into()); }
        occurrence_count += 1;
        let element = snapshot.elements.get(&urn).ok_or("Missing referenced Forma element")?;
        if element.urn != urn { return Err("Forma element revision mismatch".into()); }
        let mut children = BTreeMap::new();
        let mut keys = HashSet::new();
        stack.push(Task::Exit(urn.clone()));
        for child in &element.children {
            if occurrence_count + queued_occurrences >= MAX_OCCURRENCES {
                return Err("Forma hierarchy exceeds the queued occurrence limit".into());
            }
            if !keys.insert(&child.key) { return Err("Invalid/duplicate Forma child key".into()); }
            // Hex UTF-8 avoids delimiter collisions while keeping stable occurrence identities.
            let key: String = child.key.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
            let key = format!("key-{key}");
            let child_path = format!("{path}/{key}");
            children.insert(key, child_path.clone());
            let child_bytes = *source_bytes.get(child.urn.as_str()).ok_or("Missing referenced Forma element")?;
            reserve_output(&mut reserved, child_bytes, &child_path, max_output_bytes)?;
            stack.push(Task::Enter { urn: child.urn.clone(), path: child_path, transform: transform * matrix(child.transform)? });
            queued_occurrences += 1;
        }
        if !element.representations.contains_key("volumeMesh")
            && (element.representations.contains_key("volume25DCollection") || element.representations.contains_key("graphBuilding")) {
            return Err("Physical Forma representation has no supported volume mesh".into());
        }
        if let Some(rep) = element.representations.get("volumeMesh") {
            if rep["type"] != "linked" { return Err("Unsupported Forma volumeMesh representation".into()); }
            let blob_id = rep["blobId"].as_str().ok_or("Missing Forma mesh blob")?;
            let context = element.urn.split(':').nth(3).unwrap_or("");
            let bytes = blobs.get(&format!("{context}:{blob_id}")).ok_or("Missing Forma mesh data")?;
            let mut element_mesh_count = 0;
            let emitted = meshes::extract(bytes, rep, &transform, &mut point_count, |mesh| {
                if record_count >= MAX_OCCURRENCES { return Err("Forma hierarchy exceeds the occurrence limit".into()); }
                let index = element_mesh_count;
                let mesh_path = format!("{path}/mesh-{index}");
                children.insert(format!("mesh-{index}"), mesh_path.clone());
                output.write_mesh(&mesh_path, &mesh)?;
                element_mesh_count += 1;
                mesh_count += 1;
                record_count += 1;
                Ok(())
            })?;
            if emitted == 0 { return Err("Forma mesh selection produced no geometry".into()); }
        }
        if record_count >= MAX_OCCURRENCES { return Err("Forma hierarchy exceeds the occurrence limit".into()); }
        output.write_node(&path, &urn, element, &children, (path == "forma").then_some(&snapshot.site))?;
        record_count += 1;
    }
    if mesh_count == 0 { return Err("Proposal contains no supported volume meshes".into()); }
    output.finish()
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
