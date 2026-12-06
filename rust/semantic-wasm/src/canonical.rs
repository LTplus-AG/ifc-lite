// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Term canonicalization and deterministic blank-node skolemization.

use oxigraph::model::vocab::xsd;
use oxigraph::model::{GraphName, Literal, NamedNode, NamedOrBlankNode, Quad, Term};
use std::collections::HashMap;

/// XSD 1.1 canonical lexical form of `xsd:decimal` / `xsd:integer` without rounding.
/// Rejects leading/trailing whitespace (RDF 1.1 lexical space does not apply XML
/// whitespace collapsing, so whitespace-padded literals must remain ill-typed).
pub fn canonical_decimal_or_integer(lex: &str, integer: bool) -> Option<String> {
    if lex.is_empty() {
        return None;
    }
    let (negative, rest) = if let Some(r) = lex.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = lex.strip_prefix('+') {
        (false, r)
    } else {
        (false, lex)
    };
    let (int_part, frac_part) = match rest.split_once('.') {
        Some((a, b)) => {
            if integer {
                return None;
            }
            (a, Some(b))
        }
        None => (rest, None),
    };
    if int_part.is_empty() && frac_part.is_none_or(str::is_empty) {
        return None;
    }
    if !int_part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if let Some(frac) = frac_part {
        if !frac.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    let trimmed_int = int_part.trim_start_matches('0');
    let a = if trimmed_int.is_empty() { "0" } else { trimmed_int };
    let b = frac_part.map_or("", |f| f.trim_end_matches('0'));
    let magnitude = if b.is_empty() {
        if integer {
            a.to_string()
        } else {
            format!("{a}.0")
        }
    } else {
        format!("{a}.{b}")
    };
    if negative && a == "0" && b.is_empty() {
        Some(magnitude)
    } else if negative {
        Some(format!("-{magnitude}"))
    } else {
        Some(magnitude)
    }
}

/// How blank nodes are skolemized into deterministic `urn:skolem:` IRIs.
pub enum SkolemMode<'a> {
    /// Preserve blank nodes unchanged.
    None,
    /// Skolemize using the blank node's own identifier (`urn:skolem:<prefix>:<id>`).
    ByLabel(&'a str),
    /// Skolemize sequentially per operation (`urn:skolem:<prefix>:b<k>`).
    Sequential {
        prefix: &'a str,
        assigned: HashMap<String, usize>,
    },
}

impl<'a> SkolemMode<'a> {
    fn skolemize(&mut self, bnode_id: &str) -> Result<NamedNode, String> {
        match self {
            Self::None => unreachable!("caller checks !is_none"),
            Self::ByLabel(prefix) => {
                NamedNode::new(format!("urn:skolem:{prefix}:{bnode_id}")).map_err(|e| e.to_string())
            }
            Self::Sequential { prefix, assigned } => {
                let next = assigned.len();
                let idx = *assigned.entry(bnode_id.to_string()).or_insert(next);
                NamedNode::new(format!("urn:skolem:{prefix}:b{idx}")).map_err(|e| e.to_string())
            }
        }
    }

    fn is_none(&self) -> bool {
        matches!(self, Self::None)
    }
}

fn canonicalize_literal(literal: Literal) -> Literal {
    let dt = literal.datatype();
    let is_integer = dt == xsd::INTEGER;
    if !is_integer && dt != xsd::DECIMAL {
        return literal;
    }
    match canonical_decimal_or_integer(literal.value(), is_integer) {
        Some(canon) if canon != literal.value() => {
            Literal::new_typed_literal(canon, dt.into_owned())
        }
        _ => literal,
    }
}

pub fn normalize_quad(
    quad: Quad,
    skolem: &mut SkolemMode<'_>,
    canonicalize_numbers: bool,
) -> Result<Quad, String> {
    let subject = match quad.subject {
        NamedOrBlankNode::BlankNode(b) if !skolem.is_none() => {
            NamedOrBlankNode::NamedNode(skolem.skolemize(b.as_str())?)
        }
        other => other,
    };
    let object = match quad.object {
        Term::BlankNode(b) if !skolem.is_none() => {
            Term::NamedNode(skolem.skolemize(b.as_str())?)
        }
        Term::Literal(lit) if canonicalize_numbers => Term::Literal(canonicalize_literal(lit)),
        other => other,
    };
    Ok(Quad::new(subject, quad.predicate, object, GraphName::DefaultGraph))
}
