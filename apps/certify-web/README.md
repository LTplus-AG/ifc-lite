# certify-web

The site for certify.ifclite.dev and certify.ifclite.com. Vite and TypeScript, no framework.

| Address | What it does | What leaves the browser |
|---|---|---|
| `/` | Checks an IFC file and returns a signed receipt | The file, after you press the button |
| `/verify` | Verifies a receipt against a file with WebCrypto | Nothing. The public keys are downloaded once |
| `/scoreboard` | Benchmarks over public files, and cases where tools disagree | Nothing |
| `/trust` | What is proved, what is not, and the evidence | Nothing |

## Develop

```bash
pnpm --filter @ifc-lite/certify-web dev   # http://localhost:5186
```

`/api` and `/.well-known` go to a [certify-service](../certify-service/README.md) on port 3006. Set `CERTIFY_SERVICE_URL` for another address.

## Data

- `public/scoreboard-data.json` is the only source of the scoreboard. To publish a new run, replace this one file. `test/web.test.ts` checks that its totals add up. `scripts/build-scoreboard.mjs` makes it from a benchmark run and `scripts/scoreboard-cases.json`.
- `public/trust-data.json` comes from the rattle-ifc release through `scripts/build-trust.mjs`. Update it together with `PINNED_RELEASE` in the service. A test of the service compares the two.
- `public/samples/` has three small files made for this site.

## Deploy

Vercel, with `apps/certify-web` as root directory and access to files outside it. Before the first deployment:

1. Run certify-service at `https://certify-api.ifclite.dev`. Another address needs a change in `.env.production` and in `vercel.json` (the key rewrite and the content security policy).
2. Point both domains to the project.
