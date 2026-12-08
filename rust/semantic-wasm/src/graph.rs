// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded in-memory RDF graph backed by Oxigraph with fail-closed limits.

use crate::canonical::{normalize_quad, SkolemMode};
use oxigraph::io::{RdfFormat, RdfParser, RdfSerializer};
use oxigraph::model::{Quad, Term};
use oxigraph::sparql::{QueryResults, SparqlEvaluator};
use oxigraph::store::Store;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{self, Write};

pub const HARD_MAX_GRAPH_TRIPLES: usize = 50_000;
pub const HARD_MAX_IMPORT_BYTES: usize = 5 * 1024 * 1024;
pub const HARD_MAX_QUERY_BYTES: usize = 64 * 1024;
pub const HARD_MAX_OUTPUT_TRIPLES: usize = 5_000;
pub const HARD_MAX_OUTPUT_ROWS: usize = 5_000;
pub const HARD_MAX_OUTPUT_BYTES: usize = 512 * 1024;

struct CappedBytes {
    limit: usize,
    error_message: &'static str,
    bytes: Vec<u8>,
}

impl CappedBytes {
    fn new(limit: usize, error_message: &'static str) -> Self {
        Self {
            limit,
            error_message,
            bytes: Vec::new(),
        }
    }
}

impl Write for CappedBytes {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.limit.saturating_sub(self.bytes.len()) {
            return Err(io::Error::other(self.error_message));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReturnTriplesMode {
    None,
    Added,
    Constructed,
}

impl ReturnTriplesMode {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "none" => Ok(Self::None),
            "added" => Ok(Self::Added),
            "constructed" => Ok(Self::Constructed),
            _ => Err(format!("unsupported returnTriples mode: {raw}")),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LoadSummary {
    pub loaded: usize,
    pub added: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConstructSummary {
    pub constructed: usize,
    pub added: usize,
    pub total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub triples: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ConstructOptions<'a> {
    pub triple_limit: usize,
    pub byte_limit: usize,
    pub skolem_prefix: Option<&'a str>,
    pub canonicalize_numbers: bool,
    pub accumulate: bool,
    pub return_mode: ReturnTriplesMode,
}

#[derive(Debug, Serialize)]
struct SparqlTermJson<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    value: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    datatype: Option<&'a str>,
    #[serde(rename = "xml:lang", skip_serializing_if = "Option::is_none")]
    lang: Option<&'a str>,
}

pub struct BoundedGraph {
    store: Store,
    max_graph_triples: usize,
    max_import_bytes: usize,
    failed: bool,
}

impl BoundedGraph {
    pub fn new(max_graph_triples: usize, max_import_bytes: usize) -> Result<Self, String> {
        if !(1..=HARD_MAX_GRAPH_TRIPLES).contains(&max_graph_triples) {
            return Err(format!(
                "maxGraphTriples must be between 1 and {HARD_MAX_GRAPH_TRIPLES}"
            ));
        }
        if !(1..=HARD_MAX_IMPORT_BYTES).contains(&max_import_bytes) {
            return Err(format!(
                "maxImportBytes must be between 1 and {HARD_MAX_IMPORT_BYTES}"
            ));
        }
        Ok(Self {
            store: Store::new().map_err(|e| e.to_string())?,
            max_graph_triples,
            max_import_bytes,
            failed: false,
        })
    }

    pub fn len(&self) -> Result<usize, String> {
        self.ensure_open()?;
        self.store.len().map_err(|e| e.to_string())
    }

    pub fn is_empty(&self) -> Result<bool, String> {
        Ok(self.len()? == 0)
    }

    pub fn load(
        &mut self,
        input: &str,
        format: &str,
        skolem_prefix: Option<&str>,
        canonicalize_numbers: bool,
    ) -> Result<LoadSummary, String> {
        self.ensure_open()?;
        // Poison the graph on entry so any parse error or cap refusal prevents partial reuse.
        self.failed = true;
        if input.len() > self.max_import_bytes {
            return Err("graph input byte limit".to_string());
        }
        let rdf_format = match format {
            "ntriples" => RdfFormat::NTriples,
            "turtle" => RdfFormat::Turtle,
            _ => return Err(format!("unsupported RDF format: {format}")),
        };
        let mut skolem = match skolem_prefix {
            Some("") => return Err("skolem_prefix must be non-empty".to_string()),
            Some(prefix) => SkolemMode::ByLabel(prefix),
            None => SkolemMode::None,
        };
        let mut count = self.store.len().map_err(|e| e.to_string())?;
        let mut loaded = 0usize;
        let mut added = 0usize;
        let mut parser = RdfParser::from_format(rdf_format);
        if matches!(skolem, SkolemMode::None) {
            parser = parser.rename_blank_nodes();
        }
        for quad in parser.for_slice(input.as_bytes()) {
            let quad = quad.map_err(|e| e.to_string())?;
            let quad = normalize_quad(quad, &mut skolem, canonicalize_numbers)?;
            loaded += 1;
            if self.store.contains(&quad).map_err(|e| e.to_string())? {
                continue;
            }
            if count == self.max_graph_triples {
                return Err("private graph triple limit".to_string());
            }
            self.store.insert(&quad).map_err(|e| e.to_string())?;
            count += 1;
            added += 1;
        }
        self.failed = false;
        Ok(LoadSummary { loaded, added, total: count })
    }

    pub fn construct(
        &mut self,
        query: &str,
        opts: ConstructOptions<'_>,
    ) -> Result<ConstructSummary, String> {
        self.ensure_open()?;
        self.failed = true;
        if query.len() > HARD_MAX_QUERY_BYTES {
            return Err("query byte limit".to_string());
        }
        if !(1..=HARD_MAX_OUTPUT_TRIPLES).contains(&opts.triple_limit)
            || !(1..=HARD_MAX_OUTPUT_BYTES).contains(&opts.byte_limit)
        {
            return Err("output limit outside supported bounds".to_string());
        }
        let evaluator = SparqlEvaluator::new()
            .parse_query(query)
            .map_err(|e| e.to_string())?;
        let QueryResults::Graph(triples) = evaluator
            .on_store(&self.store)
            .execute()
            .map_err(|e| e.to_string())?
        else {
            return Err("expected CONSTRUCT".to_string());
        };
        let mut skolem = match opts.skolem_prefix {
            Some("") => return Err("skolem_prefix must be non-empty".to_string()),
            Some(prefix) => SkolemMode::Sequential {
                prefix,
                assigned: HashMap::new(),
            },
            None => SkolemMode::None,
        };
        let mut pending: Vec<Quad> = Vec::new();
        for triple in triples {
            if pending.len() == opts.triple_limit {
                return Err("graph triple limit".to_string());
            }
            let triple = triple.map_err(|e| e.to_string())?;
            let quad = normalize_quad(
                Quad::new(
                    triple.subject,
                    triple.predicate,
                    triple.object,
                    oxigraph::model::GraphName::DefaultGraph,
                ),
                &mut skolem,
                opts.canonicalize_numbers,
            )?;
            pending.push(quad);
        }
        let constructed = pending.len();
        let mut count = self.store.len().map_err(|e| e.to_string())?;
        let mut added = 0usize;
        let mut serializer = (opts.return_mode != ReturnTriplesMode::None).then(|| {
            RdfSerializer::from_format(RdfFormat::NTriples)
                .for_writer(CappedBytes::new(opts.byte_limit, "graph byte limit"))
        });

        for quad in pending {
            let is_fresh = !self.store.contains(&quad).map_err(|e| e.to_string())?;
            let did_add = if opts.accumulate && is_fresh {
                if count == self.max_graph_triples {
                    return Err("private graph triple limit".to_string());
                }
                self.store.insert(&quad).map_err(|e| e.to_string())?;
                count += 1;
                added += 1;
                true
            } else {
                false
            };
            let should_emit = match opts.return_mode {
                ReturnTriplesMode::None => false,
                ReturnTriplesMode::Constructed => true,
                ReturnTriplesMode::Added => did_add,
            };
            if should_emit {
                if let Some(ser) = serializer.as_mut() {
                    ser.serialize_triple(quad.as_ref())
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        let triples_text = match serializer {
            Some(ser) => {
                let bytes = ser.finish().map_err(|e| e.to_string())?.bytes;
                Some(String::from_utf8(bytes).map_err(|e| e.to_string())?)
            }
            None => None,
        };
        self.failed = false;
        Ok(ConstructSummary {
            constructed,
            added,
            total: count,
            triples: triples_text,
        })
    }

    pub fn select_json(
        &mut self,
        query: &str,
        row_limit: usize,
        byte_limit: usize,
    ) -> Result<String, String> {
        self.ensure_open()?;
        self.failed = true;
        if query.len() > HARD_MAX_QUERY_BYTES {
            return Err("query byte limit".to_string());
        }
        if !(1..=HARD_MAX_OUTPUT_ROWS).contains(&row_limit)
            || !(1..=HARD_MAX_OUTPUT_BYTES).contains(&byte_limit)
        {
            return Err("output limit outside supported bounds".to_string());
        }
        let evaluator = SparqlEvaluator::new()
            .parse_query(query)
            .map_err(|e| e.to_string())?;
        let QueryResults::Solutions(solutions) = evaluator
            .on_store(&self.store)
            .execute()
            .map_err(|e| e.to_string())?
        else {
            return Err("expected SELECT".to_string());
        };
        let variables: Vec<String> = solutions
            .variables()
            .iter()
            .map(|v| v.as_str().to_string())
            .collect();
        let mut writer = CappedBytes::new(byte_limit, "query byte limit");
        write!(&mut writer, "{{\"columns\":").map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut writer, &variables).map_err(|e| e.to_string())?;
        write!(&mut writer, ",\"rows\":[").map_err(|e| e.to_string())?;
        for (row_count, solution) in solutions.enumerate() {
            if row_count == row_limit {
                return Err("query row limit".to_string());
            }
            let solution = solution.map_err(|e| e.to_string())?;
            if row_count > 0 {
                writer.write_all(b",").map_err(|e| e.to_string())?;
            }
            writer.write_all(b"{").map_err(|e| e.to_string())?;
            let mut first_field = true;
            for (var, term) in solution.iter() {
                if !first_field {
                    writer.write_all(b",").map_err(|e| e.to_string())?;
                }
                first_field = false;
                serde_json::to_writer(&mut writer, var.as_str()).map_err(|e| e.to_string())?;
                writer.write_all(b":").map_err(|e| e.to_string())?;
                let json_term = term_to_json(term);
                serde_json::to_writer(&mut writer, &json_term).map_err(|e| e.to_string())?;
            }
            writer.write_all(b"}").map_err(|e| e.to_string())?;
        }
        writer.write_all(b"]}").map_err(|e| e.to_string())?;
        let text = String::from_utf8(writer.bytes).map_err(|e| e.to_string())?;
        self.failed = false;
        Ok(text)
    }

    fn ensure_open(&self) -> Result<(), String> {
        if self.failed {
            return Err("rejected job".to_string());
        }
        Ok(())
    }
}

fn term_to_json(term: &Term) -> SparqlTermJson<'_> {
    match term {
        Term::NamedNode(node) => SparqlTermJson {
            kind: "uri",
            value: node.as_str(),
            datatype: None,
            lang: None,
        },
        Term::BlankNode(node) => SparqlTermJson {
            kind: "bnode",
            value: node.as_str(),
            datatype: None,
            lang: None,
        },
        Term::Literal(lit) => {
            if let Some(lang) = lit.language() {
                SparqlTermJson {
                    kind: "literal",
                    value: lit.value(),
                    datatype: None,
                    lang: Some(lang),
                }
            } else {
                let dt = lit.datatype().as_str();
                SparqlTermJson {
                    kind: "literal",
                    value: lit.value(),
                    datatype: if dt == "http://www.w3.org/2001/XMLSchema#string" {
                        None
                    } else {
                        Some(dt)
                    },
                    lang: None,
                }
            }
        }
    }
}
