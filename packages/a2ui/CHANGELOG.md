# @ifc-lite/a2ui

## 0.4.0

### Minor Changes

- [#14299](https://github.com/LTplus-AG/ifc-lite/pull/14299) [`5337a03`](https://github.com/LTplus-AG/ifc-lite/commit/5337a031e5482b72424e042a1232401fca32f160) Thanks [@louistrue](https://github.com/louistrue)! - Align the IFC catalog and MCP consumer on A2UI web core 0.18.0 with agent
  0.4.0. The agent now validates nested renderer calls and rejects out-of-scope
  `@index` calls in v1.0 surfaces.

### Patch Changes

- [#14479](https://github.com/LTplus-AG/ifc-lite/pull/14479) [`af7b38c`](https://github.com/LTplus-AG/ifc-lite/commit/af7b38cde93fc52de17ffcaabfb4bb1152c85e2b) Thanks [@louistrue](https://github.com/louistrue)! - Declare public npm access and the source repository in the package manifest, as every other published package does. npm and the release both check them.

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
