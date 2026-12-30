# Embed viewer

A stripped-down IFClite viewer that runs in an `<iframe>` and is controlled over
`postMessage`. This package is private. To embed the viewer in your own page, see
the [embedding guide](../../docs/guide/embedding.md) and
[`@ifc-lite/embed-sdk`](../../packages/embed-sdk/README.md).

## Develop

From the repository root:

```bash
pnpm install
pnpm build
pnpm --filter @ifc-lite/viewer-embed dev   # http://localhost:3001
```

The build needs the `@ifc-lite/wasm` runtime, which is not committed: see
[development setup](../../docs/contributing/setup.md). To try a host page against
your local build, pass `origin: 'http://localhost:3001'` to `IFCLiteEmbed.create`.
