// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Evaluating the parametric occurrences of one IFCX file: the crate resolves the values of whole
//! nodes, so it checks stored values, rows and catalog packages before it evaluates, and the
//! occurrences share the per-file limits (ifcx-param `spec/limits.md`).

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};

use ifc_lite_ifcx_kernel::IfcLiteKernel;
use ifcx_param::carrier::{Composition, CompositionError, Node, NodeError, NodeFailure};
use ifcx_param::definition::{
    Bake, Definition, Evaluation, FileLimits, FileRun, Given, Instance, InstanceFailure, Meshes,
    Resolve,
};
use ifcx_param::hash::digest;
use ifcx_param::jcs::{self, Value};
use wasm_bindgen::prelude::*;

use crate::ifcx_param_slice::{success, Diagnostic};

/// The bytes the payload's allocator has given out and not taken back.
static LIVE: AtomicUsize = AtomicUsize::new(0);

/// The system allocator, counting what is live. The linear memory never shrinks, so its size does
/// not say what an evaluation holds. Each payload that evaluates files installs it.
pub struct CountingAllocator;

// SAFETY: every call goes to `System` unchanged; only a counter is kept beside it. `alloc_zeroed`
// has its default, which calls `alloc`.
unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let at = System.alloc(layout);
        if !at.is_null() {
            LIVE.fetch_add(layout.size(), Ordering::Relaxed);
        }
        at
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        System.dealloc(at, layout);
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let moved = System.realloc(at, layout, size);
        if !moved.is_null() {
            LIVE.fetch_add(size, Ordering::Relaxed);
            LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        }
        moved
    }
}

/// The live bytes one load or evaluation may add, as the `ifcx-param` npm package has it. The bake
/// and its booleans come on top: the crate does not ask there, and `limitOutput` and the budget of
/// the kernel bound them.
const CALL_BYTES: usize = 384 << 20;

/// The largest `nodes_json` accepted for one occurrence before parsing. Parsing JSON into
/// `BTreeMap`/`Value` trees multiplies its byte size several times without polling the watchdog,
/// so capping the raw input at a fraction of `CALL_BYTES` keeps the parse inside budget.
const MAX_NODES_BYTES: usize = CALL_BYTES / 8;

/// The live bytes past which nothing starts: what is left of the 4 GiB a wasm module can address is
/// about what one call can take.
const FULL_BYTES: usize = 3 << 30;

/// Keeps a quarter of the live bytes free, at least 1 MiB, asked again once half of that is used.
/// The allocator grows the linear memory by 64 KiB where it runs out, and each growth costs about
/// the same whatever its size.
fn keep_ahead() {
    static ASKED: AtomicUsize = AtomicUsize::new(0);
    let live = LIVE.load(Ordering::Relaxed);
    if live >= ASKED.load(Ordering::Relaxed) {
        let ahead = (live / 4).max(1 << 20);
        let mut room: Vec<u8> = Vec::new();
        // Where there is no such room, the allocator still finds what it can.
        let _ = room.try_reserve_exact(ahead);
        // Used, so that the compiler keeps the allocation. Freed, it stays in the linear memory.
        std::hint::black_box(&room);
        ASKED.store(live + ahead / 2, Ordering::Relaxed);
    }
}

/// The embedded documents and supplied meshes of a file, by the digest of their bytes, and the live
/// bytes past which the call in progress stops.
struct Documents {
    texts: BTreeMap<String, String>,
    meshes: Meshes,
    call_bytes: usize,
    stop_at: Cell<usize>,
}

impl Documents {
    fn start(&self) -> &Self {
        let live = LIVE.load(Ordering::Relaxed);
        self.stop_at
            .set(FULL_BYTES.min(live.saturating_add(self.call_bytes)));
        self
    }

    fn available_bytes(&self) -> usize {
        self.stop_at
            .get()
            .saturating_sub(LIVE.load(Ordering::Relaxed))
    }
}

impl Resolve for Documents {
    fn resolve(&self, _: &str, digest: &str) -> Option<String> {
        self.texts.get(digest).cloned()
    }

    fn meshes(&self) -> Option<&Meshes> {
        Some(&self.meshes)
    }

    /// Asked at each step of a load or an evaluation, so the memory grows here too.
    fn exhausted(&self) -> bool {
        keep_ahead();
        LIVE.load(Ordering::Relaxed) > self.stop_at.get()
    }
}

/// One IFCX file whose parametric occurrences are evaluated. Each definition is loaded and each
/// catalog package read once. Evaluate the occurrences in the order of their paths by UTF-16 code
/// units: once a per-file limit is exceeded, that occurrence and every later one are `pending`.
#[wasm_bindgen]
pub struct IfcxParamFile {
    documents: Documents,
    definitions: BTreeMap<String, Result<Rc<Definition>, Diagnostic>>,
    run: FileRun,
}

#[wasm_bindgen]
impl IfcxParamFile {
    /// `documents` are the canonical definitions and data packages the file embeds, and `meshes` its
    /// supplied meshes, each the string the file stores. A text is found under the digest of its
    /// bytes only. Every mesh given is on the pin list.
    #[wasm_bindgen(constructor)]
    pub fn new(documents: Vec<String>, meshes: Vec<String>) -> IfcxParamFile {
        Self::with_limits(documents, meshes, FileLimits::default(), CALL_BYTES)
    }

    /// Evaluates and bakes the occurrence at `path`. `definition_digest` is the digest its composed
    /// `ifcxparam::ref` pins. `nodes_json` is an object with the occurrence and every node its
    /// `inherits` edges reach, by path, each `{"attributes": {…}, "inherits": {…}}` with the
    /// attributes and edges the node has itself.
    #[wasm_bindgen(unchecked_return_type = "IfcxParamSliceResult")]
    pub fn evaluate(
        &mut self,
        definition_digest: &str,
        path: &str,
        nodes_json: &str,
        profile: Vec<String>,
    ) -> Result<JsValue, JsValue> {
        match self.evaluate_node(definition_digest, path, nodes_json, &profile) {
            Ok((evaluation, bake)) => success(&evaluation, &bake),
            Err(diagnostic) => serde_wasm_bindgen::to_value(&diagnostic).map_err(Into::into),
        }
    }
}

impl IfcxParamFile {
    pub(crate) fn with_limits(
        documents: Vec<String>,
        meshes: Vec<String>,
        limits: FileLimits,
        call_bytes: usize,
    ) -> Self {
        let mut pinned = Meshes::new();
        for bytes in meshes {
            let digest = digest(bytes.as_bytes());
            pinned.pin(digest.clone());
            // Bytes over a limit or of another shape leave the digest unresolved, and an occurrence
            // that places the mesh says so.
            let _ = pinned.insert(digest, &bytes);
        }
        Self {
            documents: Documents {
                texts: documents
                    .into_iter()
                    .map(|text| (digest(text.as_bytes()), text))
                    .collect(),
                meshes: pinned,
                call_bytes,
                stop_at: Cell::new(usize::MAX),
            },
            definitions: BTreeMap::new(),
            run: FileRun::new(limits),
        }
    }

    pub(crate) fn evaluate_node(
        &mut self,
        definition_digest: &str,
        path: &str,
        nodes_json: &str,
        profile: &[String],
    ) -> Result<(Evaluation, Bake), Diagnostic> {
        if let Some(stop) = self.run.stopped() {
            return Err(Diagnostic::new("pending", stop.to_string()).pending("#".into()));
        }
        let definition = self.definition(definition_digest)?;
        let available = self.documents.start().available_bytes();
        if nodes_json.len() > MAX_NODES_BYTES.min(available) {
            return Err(Diagnostic::new(
                "pending",
                "occurrence nodes exceed the memory limit".into(),
            )
            .pending("#".into()));
        }
        let nodes = nodes(nodes_json).ok_or_else(|| {
            Diagnostic::new(
                "evaluation-error",
                "Expected the nodes of an occurrence".into(),
            )
        })?;
        if self.documents.exhausted() {
            return Err(Diagnostic::new(
                "pending",
                "occurrence nodes exceed the memory limit".into(),
            )
            .pending("#".into()));
        }
        let composition = Composition::new(&nodes, path).map_err(composition_error)?;
        let instance = Instance {
            path,
            definition: &definition,
            given: Given::Node(&composition),
        };
        let mut kernel = IfcLiteKernel;
        let result = self
            .run
            .evaluate(vec![instance], profile, &self.documents, &mut kernel)
            .next();
        match result {
            Some((_, Ok(result))) => Ok(result),
            Some((_, Err(InstanceFailure::Evaluation(failure)))) => Err(node_failure(failure)),
            Some((_, Err(InstanceFailure::Bake(error)))) => Err(Diagnostic::bake(error)),
            _ => {
                let stop = self.run.stopped().map(ToString::to_string);
                let message = stop.unwrap_or_else(|| InstanceFailure::Stopped.to_string());
                Err(Diagnostic::new("pending", message).pending("#".into()))
            }
        }
    }

    /// The definition of a digest, loaded once. A load the memory watchdog stopped is tried again.
    fn definition(&mut self, digest: &str) -> Result<Rc<Definition>, Diagnostic> {
        if let Some(known) = self.definitions.get(digest) {
            return known.clone();
        }
        let Some(text) = self.documents.texts.get(digest) else {
            return Err(
                Diagnostic::new("load-error", format!("The file does not embed {digest}"))
                    .located(Some("unresolved"), "#".into()),
            );
        };
        let loaded = Definition::load_with(text, self.documents.start())
            .map(Rc::new)
            .map_err(Diagnostic::load);
        if !matches!(&loaded, Err(stopped) if stopped.status == "pending") {
            self.definitions.insert(digest.into(), loaded.clone());
        }
        loaded
    }
}

/// The nodes of `{"<path>": {"attributes": {…}, "inherits": {"<edge>": "<path>"}}}`.
fn nodes(json: &str) -> Option<BTreeMap<String, Node>> {
    let Value::Object(nodes) = jcs::parse(json).ok()? else {
        return None;
    };
    nodes
        .into_iter()
        .map(|(path, node)| {
            let Value::Object(mut node) = node else {
                return None;
            };
            let Some(Value::Object(attributes)) = node.remove("attributes") else {
                return None;
            };
            let Some(Value::Object(edges)) = node.remove("inherits") else {
                return None;
            };
            let inherits = edges
                .into_iter()
                .map(|(edge, target)| match target {
                    Value::String(target) => Some((edge, target)),
                    _ => None,
                })
                .collect::<Option<_>>()?;
            Some((
                path,
                Node {
                    attributes,
                    inherits,
                },
            ))
        })
        .collect()
}

fn composition_error(error: CompositionError) -> Diagnostic {
    let code = match &error {
        CompositionError::Invalid(errors) => errors.first().map(|first| first.code),
        _ => None,
    };
    Diagnostic {
        code,
        ..Diagnostic::new("evaluation-error", error.to_string())
    }
}

fn node_error(message: String, error: &NodeError) -> Diagnostic {
    let diagnostic = Diagnostic::new("evaluation-error", message);
    match &error.path {
        Some(path) => diagnostic.located(Some(error.code), path.clone()),
        None => Diagnostic {
            code: Some(error.code),
            ..diagnostic
        },
    }
}

fn node_failure(failure: NodeFailure) -> Diagnostic {
    match failure {
        NodeFailure::Evaluation(failure) => Diagnostic::evaluation(failure),
        NodeFailure::Value(error) => node_error(error.to_string(), &error),
        // The crate gives the errors in no particular order.
        NodeFailure::NotEvaluable(mut errors) => {
            errors.sort_by(|a, b| {
                (&a.node, &a.attribute, a.code, &a.pointer).cmp(&(
                    &b.node,
                    &b.attribute,
                    b.code,
                    &b.pointer,
                ))
            });
            match &errors[..] {
                [] => Diagnostic::new("evaluation-error", "not evaluable".into()),
                [only] => node_error(only.to_string(), only),
                [first, rest @ ..] => {
                    node_error(format!("{first}; and {} more", rest.len()), first)
                }
            }
        }
        NodeFailure::Catalog(error) => {
            let node = error.node;
            let mut diagnostic = Diagnostic::load((*error.errors).clone());
            let why = &diagnostic.message;
            diagnostic.message = format!("the catalog package of {node} does not load: {why}");
            diagnostic
        }
        failure => Diagnostic::new("evaluation-error", failure.to_string()),
    }
}
