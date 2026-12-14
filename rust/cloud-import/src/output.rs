/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
use crate::{Element, Result, Snapshot, OUTPUT_LIMIT_ERROR};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, io::{self, Write}};

struct CountingWriter<W> {
    inner: W,
    written: u64,
    limit: u64,
    exceeded: bool,
}

impl<W: Write> CountingWriter<W> {
    fn new(inner: W, limit: u64) -> Self { Self { inner, written: 0, limit, exceeded: false } }

    fn failure(&self) -> String {
        if self.exceeded { OUTPUT_LIMIT_ERROR.into() } else { "Could not write Forma artifact".into() }
    }

    fn raw(&mut self, bytes: &[u8]) -> Result<()> {
        if self.write_all(bytes).is_err() { return Err(self.failure()); }
        Ok(())
    }

    fn json<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<()> {
        if serde_json::to_writer(&mut *self, value).is_err() { return Err(self.failure()); }
        Ok(())
    }

    fn finish(&mut self) -> Result<()> {
        if self.flush().is_err() { return Err(self.failure()); }
        Ok(())
    }
}

impl<W: Write> Write for CountingWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let length = bytes.len() as u64;
        if length > self.limit.saturating_sub(self.written) {
            self.exceeded = true;
            return Err(io::Error::other(OUTPUT_LIMIT_ERROR));
        }
        let written = self.inner.write(bytes)?;
        self.written += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> { self.inner.flush() }
}

fn json_len<T: ?Sized + Serialize>(value: &T, error: &'static str) -> Result<u64> {
    let mut counter = CountingWriter::new(io::sink(), u64::MAX);
    serde_json::to_writer(&mut counter, value).map_err(|_| error)?;
    Ok(counter.written)
}

pub fn element_output_floor(element: &Element) -> Result<u64> {
    const ERROR: &str = "Invalid Forma element metadata";
    Ok(json_len(&element.properties, ERROR)? + json_len(&element.metadata, ERROR)? + json_len(&element.representations, ERROR)?)
}

pub fn value_output_floor(value: &Value) -> Result<u64> { json_len(value, "Invalid Forma metadata") }

pub struct ArtifactWriter<W> {
    output: CountingWriter<W>,
    first_data: bool,
}

impl<W: Write> ArtifactWriter<W> {
    pub fn new(writer: W, limit: u64, snapshot: &Snapshot) -> Result<Self> {
        let mut output = CountingWriter::new(writer, limit);
        output.raw(br#"{"header":{"id":"#)?;
        output.json(&snapshot.revision_id)?;
        output.raw(br#","ifcxVersion":"ifcx_alpha","dataVersion":"#)?;
        output.json(&snapshot.revision_id)?;
        output.raw(br#","author":"Autodesk Forma","timestamp":"#)?;
        let timestamp = snapshot.elements.get(&snapshot.revision_id)
            .and_then(|element| element.metadata.get("createdAt")).and_then(Value::as_str)
            .unwrap_or("1970-01-01T00:00:00Z");
        output.json(timestamp)?;
        output.raw(br#"},"imports":[{"uri":"https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx"},{"uri":"https://ifcx.dev/@standards.buildingsmart.org/ifc/core/prop@v5a.ifcx"},{"uri":"https://ifcx.dev/@openusd.org/usd@v1.ifcx"}],"schemas":{},"data":["#)?;
        Ok(Self { output, first_data: true })
    }

    fn separator(&mut self) -> Result<()> {
        if !self.first_data { self.output.raw(b",")?; }
        self.first_data = false;
        Ok(())
    }

    pub fn write_mesh(&mut self, path: &str, attributes: &Value) -> Result<()> {
        self.separator()?;
        self.output.raw(br#"{"path":"#)?;
        self.output.json(path)?;
        self.output.raw(br#","attributes":"#)?;
        self.output.json(attributes)?;
        self.output.raw(b"}")
    }

    pub fn write_node(&mut self, path: &str, urn: &str, element: &Element,
        children: &BTreeMap<String, String>, site: Option<&Value>) -> Result<()> {
        self.separator()?;
        self.output.raw(br#"{"path":"#)?;
        self.output.json(path)?;
        self.output.raw(br#","attributes":{"bsi::ifc::class":"#)?;
        let class: &[u8] = if site.is_some() {
            br#"{"code":"IfcSite","uri":"https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcSite"}"#
        } else {
            br#"{"code":"IfcBuildingElementProxy","uri":"https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcBuildingElementProxy"}"#
        };
        self.output.raw(class)?;
        self.output.raw(br#","bsi::ifc::prop::Name":"#)?;
        self.output.json(element.properties.get("name").and_then(Value::as_str).unwrap_or(urn))?;
        self.output.raw(br#","autodesk::SourceUrn":"#)?;
        self.output.json(urn)?;
        self.output.raw(br#","autodesk::Properties":"#)?;
        self.output.json(&element.properties)?;
        self.output.raw(br#","autodesk::Metadata":"#)?;
        self.output.json(&element.metadata)?;
        self.output.raw(br#","autodesk::Representations":"#)?;
        self.output.json(&element.representations)?;
        if let Some(site) = site {
            self.output.raw(br#","autodesk::Site":"#)?;
            self.output.json(site)?;
            self.write_georeference(site)?;
        }
        self.output.raw(br#"},"children":"#)?;
        self.output.json(children)?;
        self.output.raw(b"}")
    }

    fn write_georeference(&mut self, site: &Value) -> Result<()> {
        let Some(system) = site.get("coordinateSystem") else { return Ok(()) };
        let srid = system["srid"].as_str().map(str::to_string)
            .or_else(|| system["srid"].as_u64().map(|value| value.to_string()));
        let point = system["refPoint"].as_array();
        let (Some(srid), Some(point)) = (srid, point) else { return Ok(()) };
        if point.len() < 2 { return Ok(()) }
        let (Some(east), Some(north)) = (point[0].as_f64(), point[1].as_f64()) else { return Ok(()) };
        let name = if srid.starts_with("EPSG:") { srid } else { format!("EPSG:{srid}") };
        let georeference = json!({
            "IfcProjectedCRS":{"Name":name,"MapUnit":"METRE"},
            "IfcMapConversion":{"Eastings":east,"Northings":north,"OrthogonalHeight":0,"XAxisAbscissa":1,"XAxisOrdinate":0,"Scale":1}
        });
        self.output.raw(br#","ifclite::georeference::v1":"#)?;
        self.output.json(&georeference)
    }

    pub fn finish(mut self) -> Result<()> {
        self.output.raw(b"]}")?;
        self.output.finish()
    }
}
