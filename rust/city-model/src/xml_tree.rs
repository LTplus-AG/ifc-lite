// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::limits::{check, Budget};
use crate::{CityError, ParseOptions};
use quick_xml::{events::Event, name::ResolveResult, reader::NsReader};
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

pub(crate) const GML: &str = "http://www.opengis.net/gml";
pub(crate) const XLINK: &str = "http://www.w3.org/1999/xlink";
pub(crate) fn invalid(message: impl Into<String>) -> CityError {
    CityError::Invalid(message.into())
}
/// Namespace names by their spelling in the source. Each is stored once, however
/// many elements use it, in the normalized form that XML compares.
#[derive(Default)]
struct Namespaces(HashMap<String, Rc<str>>);
impl Namespaces {
    fn resolve(&mut self, value: ResolveResult<'_>) -> Result<Rc<str>, CityError> {
        let raw = match value {
            ResolveResult::Bound(ns) => ns.into_inner(),
            ResolveResult::Unbound => "",
            ResolveResult::Unknown(prefix) => {
                return Err(invalid(format!("undeclared XML namespace: {prefix}")))
            }
        };
        if let Some(known) = self.0.get(raw) {
            return Ok(known.clone());
        }
        let spaced = raw.replace(['\t', '\n', '\r'], " ");
        let name: Rc<str> = quick_xml::escape::unescape(&spaced)
            .map_err(|e| invalid(e.to_string()))?
            .into();
        self.0.insert(raw.to_owned(), name.clone());
        Ok(name)
    }
}
#[derive(Debug)]
pub(crate) struct Node {
    pub namespace: Rc<str>,
    pub name: String,
    pub attrs: BTreeMap<(Rc<str>, String), String>,
    pub parent: Option<usize>,
    pub children: Vec<usize>,
    pub text: String,
}
impl Node {
    pub fn attr(&self, namespace: &str, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|((ns, local), _)| **ns == *namespace && local == name)
            .map(|(_, value)| value.as_str())
    }
    pub fn is(&self, namespace: &str, name: &str) -> bool {
        *self.namespace == *namespace && self.name == name
    }
}
pub(crate) struct Tree {
    pub nodes: Vec<Node>,
    pub ids: BTreeMap<String, usize>,
    pub envelope: Option<usize>,
}
impl Tree {
    pub fn inherited<'a>(&'a self, mut index: usize, name: &str) -> Option<&'a str> {
        // Parent indices strictly decrease, so no source references are followed.
        loop {
            let node = &self.nodes[index];
            if let Some(value) = node.attr("", name) {
                return Some(value);
            }
            match node.parent {
                Some(parent) => index = parent,
                None => break,
            }
        }
        self.envelope.and_then(|i| self.nodes[i].attr("", name))
    }
}

pub(crate) fn read(
    bytes: &[u8],
    options: &ParseOptions,
    budget: &mut Budget<'_>,
) -> Result<Tree, CityError> {
    check(bytes.len(), options.limits.max_bytes, "input bytes")?;
    let mut reader = NsReader::from_reader(bytes);
    reader.config_mut().check_end_names = true;
    let mut tree = Tree {
        nodes: Vec::new(),
        ids: BTreeMap::new(),
        envelope: None,
    };
    let mut namespaces = Namespaces::default();
    let mut stack = Vec::new();
    let mut closed = false;
    let mut events = 0usize;
    loop {
        let event = reader.read_event().map_err(|e| invalid(e.to_string()))?;
        events = events.saturating_add(1);
        check(events, options.limits.max_values, "XML events")?;
        let empty = matches!(&event, Event::Empty(_));
        match event {
            Event::Start(start) | Event::Empty(start) => {
                if closed {
                    return Err(invalid("multiple XML document roots"));
                }
                check(stack.len() + 1, options.limits.max_nesting, "XML nesting")?;
                check(
                    tree.nodes.len() + 1,
                    options.limits.max_xml_nodes,
                    "XML nodes",
                )?;
                let (ns, local) = reader.resolver().resolve_element(start.name());
                let mut node = Node {
                    namespace: namespaces.resolve(ns)?,
                    name: local.as_ref().to_owned(),
                    attrs: BTreeMap::new(),
                    parent: stack.last().copied(),
                    children: Vec::new(),
                    text: String::new(),
                };
                for attr in start.attributes() {
                    let attr = attr.map_err(|e| invalid(e.to_string()))?;
                    if attr.key.as_ref() == "xmlns" || attr.key.as_ref().starts_with("xmlns:") {
                        continue;
                    }
                    let (ns, local) = reader.resolver().resolve_attribute(attr.key);
                    let key = (namespaces.resolve(ns)?, local.as_ref().to_owned());
                    let value = attr
                        .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        .map_err(|e| invalid(e.to_string()))?
                        .into_owned();
                    budget.references(1)?;
                    if node.attrs.insert(key, value).is_some() {
                        return Err(invalid("duplicate XML attribute"));
                    }
                }
                let index = tree.nodes.len();
                if let Some(id) = node.attr(GML, "id") {
                    if tree.ids.insert(id.into(), index).is_some() {
                        return Err(invalid(format!("duplicate gml:id {id}")));
                    }
                }
                if tree.envelope.is_none() && node.is(GML, "Envelope") && stack.len() == 2 {
                    tree.envelope = Some(index);
                }
                if let Some(parent) = node.parent {
                    tree.nodes[parent].children.push(index);
                }
                tree.nodes.push(node);
                if !empty {
                    stack.push(index);
                } else if stack.is_empty() {
                    closed = true;
                }
            }
            Event::End(_) => {
                if stack.pop().is_none() {
                    return Err(invalid("unexpected XML end"));
                }
                if stack.is_empty() {
                    closed = true;
                }
            }
            Event::Text(value) => {
                let decoded = value.xml10_content();
                if let Some(&i) = stack.last() {
                    tree.nodes[i].text.push_str(&decoded);
                } else if !decoded.trim().is_empty() {
                    return Err(invalid("text outside XML root"));
                }
            }
            Event::CData(value) => {
                let decoded = value.xml10_content();
                if let Some(&i) = stack.last() {
                    tree.nodes[i].text.push_str(&decoded);
                } else {
                    return Err(invalid("CDATA outside XML root"));
                }
            }
            Event::GeneralRef(value) => {
                let raw = value.xml10_content();
                let encoded = format!("&{raw};");
                let decoded =
                    quick_xml::escape::unescape(&encoded).map_err(|e| invalid(e.to_string()))?;
                if let Some(&i) = stack.last() {
                    tree.nodes[i].text.push_str(&decoded);
                } else {
                    return Err(invalid("entity reference outside XML root"));
                }
            }
            Event::DocType(_) => return Err(invalid("DTD and entity declarations are forbidden")),
            Event::Eof => break,
            Event::Decl(declaration) => {
                if declaration
                    .version()
                    .map_err(|e| invalid(e.to_string()))?
                    .as_ref()
                    != "1.0"
                {
                    return Err(invalid("only XML 1.0 is supported"));
                }
            }
            Event::PI(_) | Event::Comment(_) => {}
        }
    }
    if !closed || !stack.is_empty() || tree.nodes.is_empty() {
        return Err(invalid("incomplete XML document"));
    }
    Ok(tree)
}
