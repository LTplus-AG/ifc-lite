// SPDX-License-Identifier: MPL-2.0
//! The glTF document as JSON text, the same bytes `serde_json` writes for it.
//!
//! On a large model the JSON is bigger than the shared geometry, and nearly all
//! of it is three arrays: nodes, meshes and accessors. They are written in
//! pieces of a fixed number of items, on the pool's threads. The cuts depend
//! on the item count only, so the text does not depend on the thread count.

use serde::Serialize;

use super::schema::Gltf;

/// Items per piece: about half a megabyte of nodes with ids.
const PIECE: usize = 4096;

fn value(out: &mut Vec<u8>, item: &impl Serialize) {
    serde_json::to_writer(out, item).expect("glTF JSON serializes");
}

/// The items of one piece, comma-separated.
fn piece<T: Serialize>(out: &mut Vec<u8>, items: &[T]) {
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        value(out, item);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn pieces<T: Serialize + Sync>(items: &[T]) -> Vec<Vec<u8>> {
    use rayon::prelude::*;
    let text = |chunk: &[T]| {
        let mut out = Vec::new();
        piece(&mut out, chunk);
        out
    };
    items.par_chunks(PIECE).map(text).collect()
}

fn array<T: Serialize + Sync>(out: &mut Vec<u8>, items: &[T]) {
    out.push(b'[');
    #[cfg(not(target_arch = "wasm32"))]
    if items.len() > PIECE {
        let parts = pieces(items);
        out.reserve(parts.iter().map(|part| part.len() + 1).sum());
        for (i, part) in parts.into_iter().enumerate() {
            if i > 0 {
                out.push(b',');
            }
            out.extend_from_slice(&part);
        }
        out.push(b']');
        return;
    }
    piece(out, items);
    out.push(b']');
}

/// `,"name":` and then the value `write` appends.
fn field(out: &mut Vec<u8>, name: &str, write: impl FnOnce(&mut Vec<u8>)) {
    out.extend_from_slice(b",\"");
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(b"\":");
    write(out);
}

fn optional(out: &mut Vec<u8>, name: &str, item: &Option<impl Serialize>) {
    if let Some(item) = item {
        field(out, name, |out| value(out, item));
    }
}

/// The whole document, members in the order of [`Gltf`]'s fields.
pub(super) fn document(gltf: &Gltf<'_>) -> Vec<u8> {
    let mut out = b"{\"asset\":".to_vec();
    value(&mut out, &gltf.asset);
    field(&mut out, "scene", |out| value(out, &gltf.scene));
    field(&mut out, "scenes", |out| value(out, &gltf.scenes));
    field(&mut out, "nodes", |out| array(out, &gltf.nodes));
    field(&mut out, "meshes", |out| array(out, &gltf.meshes));
    optional(&mut out, "materials", &gltf.materials);
    field(&mut out, "accessors", |out| array(out, &gltf.accessors));
    field(&mut out, "bufferViews", |out| value(out, &gltf.buffer_views));
    field(&mut out, "buffers", |out| value(out, &gltf.buffers));
    optional(&mut out, "extensionsUsed", &gltf.extensions_used);
    optional(&mut out, "extensionsRequired", &gltf.extensions_required);
    optional(&mut out, "images", &gltf.textures.images);
    optional(&mut out, "samplers", &gltf.textures.samplers);
    optional(&mut out, "textures", &gltf.textures.textures);
    out.push(b'}');
    out
}

#[cfg(test)]
#[path = "json_text_tests.rs"]
mod tests;
