# @ifc-lite/a2ui

## 0.3.0

### Minor Changes

- [#11797](https://github.com/LTplus-AG/ifc-lite/pull/11797) [`e3432ad`](https://github.com/LTplus-AG/ifc-lite/commit/e3432ade5063fd9c3d7e5579890b14f64fd8540e) Thanks [@louistrue](https://github.com/louistrue)! - Align the IFC catalog, viewer renderer and MCP consumer on A2UI web core 0.16.1
  and preserve the shared Zod 3 schema dialect under the workspace's Zod 4 version.
  The v1.0 catalog now requires `TextField.value` and omits the explicit
  `unevaluatedProperties: false` restriction from the eight IFC component schemas.

## 0.2.0

### Minor Changes

- [#11344](https://github.com/LTplus-AG/ifc-lite/pull/11344) [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980) Thanks [@louistrue](https://github.com/louistrue)! - New package: the A2UI v1.0 IFC catalog (layout primitives plus EntityTable, EntityList, EntityCard, StatGroup, GroupChart, ColorLegend, ActionBar and Callout), an Express-format agent wrapper for prompting and streaming parse, a declarative `IfcQuerySpec`, model-aware entity ref encoding, the action trust policy, and deterministic surface builders for scripts and MCP tools.

- [#11344](https://github.com/LTplus-AG/ifc-lite/pull/11344) [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980) Thanks [@louistrue](https://github.com/louistrue)! - Show interactive IFC query, IDS and clash results in MCP Apps hosts with A2UI v1.0. Relay result actions to the connected viewer, support data-bound color legends, and let paired agents deliver A2UI surfaces into a live main viewer tab.
