# ifcx-param spec sketch

Status: draft data shapes for discussion. Names and keys will change. The normative
spec will be written in M0. This sketch shows that the ADRs fit together on one example.

## Layers of a definition

```
definition
├── header        id, version, language version, class, licence
├── inputs        typed, unit-aware parameters with defaults, ranges, UI hints
├── context       declared context inputs (host, anchors, paths)
├── tables        variant tables: named rows setting several inputs
├── derived       named expressions over inputs (read-only values)
├── checks        boolean expressions that must hold
├── geometry      op graph emitting procedural records, per representation
├── interface     anchors, ports, voids, envelopes
├── properties    parameter → pset/bSDD property mappings
├── migrations    declarative mappings from earlier versions
└── flex          sample value sets with expected results (tests)
```

## Example: a casement window

Text syntax for expressions; the stored form is the JSON AST.

```jsonc
{
  "id": "example.org/windows/casement",
  "version": "1.2.0",
  "language": "ifcx-param/1.0",
  "class": "IfcWindow",
  "licence": "CC-BY-4.0",

  "inputs": {
    "Width":       { "type": "length", "default": "900 mm",  "range": ["400 mm", "1800 mm"], "step": "10 mm" },
    "Height":      { "type": "length", "default": "1200 mm", "range": ["400 mm", "2400 mm"] },
    "FrameDepth":  { "type": "length", "default": "70 mm" },
    "FrameWidth":  { "type": "length", "default": "60 mm" },
    "Opening":     { "type": "enum", "values": ["left", "right", "fixed"], "default": "left" },
    "Sill":        { "type": "length", "default": "900 mm", "scope": "instance" }
  },

  "context": {
    "host": { "kind": "wall", "provides": { "thickness": "length" }, "required": true }
  },

  "tables": {
    "Standard": {
      "columns": ["Width", "Height"],
      "rows": { "W09H12": ["900 mm", "1200 mm"], "W12H12": ["1200 mm", "1200 mm"] },
      "mustMatchRow": false
    }
  },

  "derived": {
    "Sashes":     "if(Width > 1200 mm, 2, 1)",
    "SashWidth":  "(Width - 2 * FrameWidth) / Sashes",
    "Inset":      "(host.thickness - FrameDepth) / 2"
  },

  "checks": {
    "fitsHost":   { "expr": "FrameDepth <= host.thickness", "message": "Frame deeper than wall" }
  },

  "geometry": {
    "Body": [
      { "id": "frame", "op": "extrude",
        "profile": { "op": "rectangleHollow", "x": "Width", "y": "Height", "wall": "FrameWidth" },
        "depth": "FrameDepth", "at": { "translate": ["0 m", "Inset", "0 m"] } },
      { "id": "sash", "op": "repeat", "count": "Sashes", "max": 4, "key": "i",
        "body": { "op": "extrude",
                  "profile": { "op": "rectangle", "x": "SashWidth", "y": "Height - 2 * FrameWidth" },
                  "depth": "20 mm",
                  "at": { "translate": ["FrameWidth + i * SashWidth", "Inset + 25 mm", "FrameWidth"] } } }
    ],
    "Plan": [ { "op": "section", "of": "Body", "at": "1 m" } ]
  },

  "interface": {
    "anchors": { "origin": { "point": ["0 m", "0 m", "0 m"] }, "sill": { "point": ["0 m", "0 m", "0 m"] } },
    "voids":   { "opening": { "op": "box", "x": "Width", "y": "host.thickness", "z": "Height", "applyTo": "host" } },
    "envelopes": { "operation": { "op": "box", "x": "Width", "y": "Width / Sashes", "z": "Height", "kind": "functional" } }
  },

  "properties": {
    "Pset_WindowCommon.IsExternal": "true",
    "Width":  { "bsdd": "https://identifier.buildingsmart.org/uri/…/width" }
  },

  "migrations": {
    "1.1.0": { "rename": { "SillHeight": "Sill" } }
  },

  "flex": [
    { "values": { "Width": "1500 mm" }, "context": { "host.thickness": "300 mm" },
      "expect": { "Sashes": 2, "checks": "pass" } },
    { "values": { "FrameDepth": "400 mm" }, "context": { "host.thickness": "300 mm" },
      "expect": { "checks": { "fitsHost": "fail" } } }
  ]
}
```

## Carried in IFCX

The definition is published at a URI and imported. A type node binds it and sets type
values; an occurrence inherits the type and overrides one value. Each value is its own
attribute key so composition overrides one at a time
([ADR 0009](adr/0009-types-instances-and-variant-tables.md)).

```jsonc
{ "path": "type-w12",
  "attributes": {
    "ifcx::param::ref":           { "definition": "example.org/windows/casement@1.2.0", "digest": "sha256-…" },
    "ifcx::param::row":           "W12H12",
    "ifcx::param::value::Width":  "1200 mm",
    "ifcx::param::value::Height": "1200 mm"
  } },

{ "path": "window-17",
  "inherits": { "type": "type-w12" },
  "children": { "Body": "window-17-body" },
  "attributes": {
    "ifcx::param::value::Sill":   "750 mm",
    "ifcx::param::bind::host":    "wall-3"
  } },

{ "path": "window-17-body",
  "attributes": {
    "usd::usdgeom::mesh":         { "…": "baked display mesh" },
    "ifcx::param::derived": {
      "definition": "example.org/windows/casement@1.2.0",
      "sourceHash": "sha256-<RFC 8785 canonical hash of definition digest + resolved values + resolved context>",
      "evaluator":  "ifc-lite-param/0.1.0",
      "tolerance":  "1e-6 m"
    }
  } }
```

Once the IFCX procedural tier is settled, the body also carries procedural records
([ADR 0007](adr/0007-geometry-ops-emit-procedural-tier.md)); the mesh stays as the
always-present display tier.

## Evaluation

1. Load: parse, resolve imports by digest, typecheck (units included), compute the static
   cost bound (iteration `max` values multiply), reject cycles in `derived`.
2. Resolve: composed values → apply row → apply instance overrides → defaults → bind
   context.
3. Run `derived` in dependency order, then `checks`.
4. Run the geometry graph per requested representation. Unknown ops in a newer language
   version are an error for the evaluator, never for a reader of baked geometry.
5. Emit procedural records, properties, interface outputs, diagnostics and `sourceHash`.

Evaluation is a pure function of (definition digest, resolved values, resolved context,
language version). Nothing else is readable.
