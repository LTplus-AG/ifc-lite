<!-- This Source Code Form is subject to the terms of the Mozilla Public
   - License, v. 2.0. If a copy of the MPL was not distributed with this
   - file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

# Deploy certify

| Address | What runs there |
|---|---|
| `certify-api.ifclite.dev` | [certify-service](README.md), on Fly.io or with Docker Compose |
| `certify.ifclite.dev`, `certify.ifclite.com` | [certify-web](../certify-web/README.md), on Vercel |

Run every command from the repository root, after this service is on `main`. The commands use `gh`, `jq`, `curl` and Node.

## 1. Publish the images

The workflow [rattle-containers.yml](../../.github/workflows/rattle-containers.yml) publishes the verified-programs image `ghcr.io/ltplus-ag/ifc-lite-rattle` for the release pinned in [the tarball checksum](../../docker/rattle/rattle-ifc-linux-x86_64.tar.gz.sha256) (`v0.3.0`). The workflow runs from `main` only.

```bash
gh workflow run rattle-containers.yml --repo LTplus-AG/ifc-lite --ref main \
  -f rattle_release_url=https://github.com/LTplus-AG/ifc-rattle/releases/download/v0.3.0/rattle-ifc-linux-x86_64.tar.gz \
  -f rattle_tarball_sha256=01a39a226922935abf245fe7a0c1026e935ba9ab59d1d41e723222044a06422d \
  -f image_tag=v0.3.0 \
  -f publish=true
```

This publishes `ghcr.io/ltplus-ag/ifc-lite-rattle:v0.3.0`. New GHCR packages are private, and Fly.io pulls only public images. When the run is green, an administrator makes the package public in its settings. Then check the build provenance:

```bash
gh attestation verify oci://ghcr.io/ltplus-ag/ifc-lite-rattle:v0.3.0 --repo LTplus-AG/ifc-lite
```

The `certify-service` image itself is built separately from [apps/certify-service/Dockerfile](Dockerfile), which pins `ghcr.io/ltplus-ag/ifc-lite-rattle:v0.1.0` to match `PINNED_RELEASE` in [src/config.ts](src/config.ts) (`3661df5a9b2f2c6bd1f1944317291a7e4bc30fce`):

```bash
docker build --platform=linux/amd64 -f apps/certify-service/Dockerfile -t ghcr.io/ltplus-ag/ifc-lite-certify-service:v0.1.0 .
```

Note that [deploy/fly.toml](deploy/fly.toml) pulls `ghcr.io/ltplus-ag/ifc-lite-certify-service` from GHCR, so deploying to Fly.io requires either pushing the built service image to GHCR separately or pointing `deploy/fly.toml` at an existing published service image.

## 2. Make the signing key

```bash
node apps/certify-service/deploy/keygen.mjs --out ~/certify-keys
```

| File | Content |
|---|---|
| `certify-signing-key.pem` | The private key, for Fly.io |
| `certify.env` | The same key as `CERTIFY_SIGNING_KEY_PEM`, for Docker Compose. `CERTIFY_SIGNING_KEY_ID` is only for your own checks |
| `ifc-certify-keys.json` | The public keys, as the service will publish them |

Keep a copy of the private key in a password manager, and never commit it. To replace a key later, see [Change the key](README.md#change-the-key).

## 3. Deploy the service

Choose one of the two hosts.

### Fly.io

App names are unique across Fly.io. If `ifclite-certify-api` is taken, change `app` in [fly.toml](deploy/fly.toml) and the commands below.

```bash
fly apps create ifclite-certify-api
cat ~/certify-keys/certify-signing-key.pem | fly secrets set --app ifclite-certify-api CERTIFY_SIGNING_KEY_PEM=-
fly deploy --config apps/certify-service/deploy/fly.toml
fly certs add certify-api.ifclite.dev --app ifclite-certify-api
```

Create the DNS records that the last command prints, and wait until `fly certs check certify-api.ifclite.dev --app ifclite-certify-api` succeeds. Do not put another proxy in front, or change `TRUST_PROXY_HOPS` with it.

### Docker Compose

Point the DNS record of `certify-api.ifclite.dev` to the host, and copy `certify.env` there. Then:

```bash
docker compose --env-file ~/certify-keys/certify.env -f apps/certify-service/deploy/docker-compose.yml up -d --wait
```

The service listens on `127.0.0.1:3006` only. Caddy adds TLS with this Caddyfile:

```caddyfile
certify-api.ifclite.dev {
	reverse_proxy 127.0.0.1:3006
}
```

With Nginx, the defaults refuse files over 1 MB and write uploads to disk, so set all of these:

```nginx
location / {
    proxy_pass http://127.0.0.1:3006;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 50m;
    proxy_request_buffering off;
    proxy_http_version 1.1;
    proxy_read_timeout 180s;
}
```

### Check it

```bash
curl -fsS https://certify-api.ifclite.dev/api/health | jq
curl -fsS https://certify-api.ifclite.dev/.well-known/ifc-certify-keys.json | jq -S . | diff - <(jq -S . ~/certify-keys/ifc-certify-keys.json) && echo "key OK"
```

The health answer must have `"ephemeralKey": false`, the commit from step 1 as `rattleIfcCommit`, and your key id as `keyId`.

## 4. Deploy the site

1. In Vercel, import `LTplus-AG/ifc-lite` as a new project named `ifc-lite-certify`. Set Root Directory to `apps/certify-web`, and keep access to files outside it on.
2. Keep Production Branch set to `main`. [vercel.json](../certify-web/vercel.json) turns off deployments from Git for every branch, `main` too. A merge does not change the site.
3. Add both domains, and create the DNS records that Vercel shows. Neither domain may redirect to the other, because each one publishes the keys itself.

   ```bash
   vercel domains add certify.ifclite.dev ifc-lite-certify
   vercel domains add certify.ifclite.com ifc-lite-certify
   ```

4. Publish by hand, from a checkout of this repository. `COMMIT` is the full SHA of the commit that was checked for publishing. The block builds it in a fresh folder beside the checkout and uploads it. The two addresses do not change yet:

   ```bash
   COMMIT=<full SHA of the checked commit>
   ```

   ```bash
   (
     set -euo pipefail
     git fetch -q origin main
     git merge-base --is-ancestor "$COMMIT" origin/main || { echo "STOP: this commit is not on main"; exit 1; }
     git worktree add -q --detach ../publish-certify "$COMMIT" || { echo "STOP: could not make the folder ../publish-certify"; exit 1; }
     cd ../publish-certify
     echo "building $(git log -1 --format='%H %s')"
     BACK=$(vercel inspect certify.ifclite.dev --scope ltplus --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).id')
     echo "$BACK" | grep -q '^dpl_' || { echo "STOP: no ID for the way back"; exit 1; }
     trap 'rm -f .env.local apps/certify-web/.env.local .vercel/.env.production.local' EXIT
     vercel link --yes --project ifc-lite-certify --scope ltplus
     vercel pull --yes --environment=production --scope ltplus
     vercel build --prod
     rm -f .env.local apps/certify-web/.env.local .vercel/.env.production.local
     test -f .vercel/output/config.json || { echo "STOP: there is no build"; exit 1; }
     if grep -rlE 'VERCEL_OIDC_TOKEN|eyJ[A-Za-z0-9_-]{10,}\.eyJ' .vercel/output; then echo "STOP: a token is in the build"; exit 1; fi
     vercel deploy --prebuilt --prod --skip-domain --scope ltplus
     echo "UPLOADED. The way back is $BACK"
   )
   ```

   `vercel link` and `vercel pull` can write a login token into the three files that the block deletes before the upload. Without the line `UPLOADED`, stop and find the reason. Note the ID in that line.

   `vercel deploy` prints an address of its own. Only people with a Vercel login in the team can open it. Look at every page there, and use Verify and Compare. Checking a file does not work there, because the service accepts only the two real addresses. Then move both addresses to it:

   ```bash
   vercel promote <address or ID> --scope ltplus
   vercel inspect certify.ifclite.dev --scope ltplus
   vercel inspect certify.ifclite.com --scope ltplus
   ```

   Both must show the new deployment. Check one of the samples on both sites at once. If anything fails, go back with the ID from the line `UPLOADED`:

   ```bash
   vercel rollback <ID> --scope ltplus
   ```

   After a rollback, Vercel does not move the addresses to a new deployment by itself until the next `vercel promote`.

   When all is well, remove the folder, from your own checkout. The same command removes one that is left from an earlier try. If Git refuses, look at what was changed there first:

   ```bash
   git worktree remove ../publish-certify
   ```

`vercel.json` forwards only `/.well-known/ifc-certify-keys.json` to `certify-api.ifclite.dev`. It does not forward `/api/*`: the browser uploads straight to the service, whose address is in [.env.production](../certify-web/.env.production). The service must therefore allow both sites as origins, which both files in `deploy/` do. Check both:

```bash
for site in https://certify.ifclite.dev https://certify.ifclite.com; do
  curl -fsS "$site/.well-known/ifc-certify-keys.json" | jq -r '.keys[].kid'
  curl -fsS -D - -o /dev/null -H "Origin: $site" https://certify-api.ifclite.dev/api/health | grep -i access-control-allow-origin
done
```

## 5. Smoke-test, then npm

Sign a real file, and verify the receipt without the network:

```bash
curl -fsS --data-binary @apps/certify-web/public/samples/clean-ifc4.ifc \
  'https://certify-api.ifclite.dev/api/certify?format=receipt' > /tmp/clean.receipt.json
npx @ifc-lite/cli@latest verify-receipt /tmp/clean.receipt.json apps/certify-web/public/samples/clean-ifc4.ifc \
  --pubkey ~/certify-keys/ifc-certify-keys.json
```

The command prints `GENUINE` and exits with 0. It needs the first CLI release after 0.58.0. Until then, use `https://certify.ifclite.dev/verify`. Also upload a file at `https://certify.ifclite.dev`, which tests CORS and the content security policy.

### `@ifc-lite/rattle-linux-x64`

The site does not need this package. It is `private` today, and [release.yml](../../.github/workflows/release.yml) does not put the programs into its `bin/`, so a release now would publish it empty. In one pull request:

1. Make the release copy the 30 programs, the 6 rule tables and `SHA256SUMS` of the pinned release into `packages/rattle-linux-x64/bin/`, and stop if one is missing.
2. In its `package.json`, remove `private` and add `"publishConfig": { "access": "public" }`. Add the name to [npm-trusted-publishers.json](../../scripts/npm-trusted-publishers.json).
3. Before the merge, a maintainer with npm 2FA runs this on that branch, with npm 11.15 or later. It publishes a placeholder and sets up trusted publishing (OIDC) for `release.yml`. Run it without `--execute` first to see what it does.

   ```bash
   node scripts/bootstrap-npm-package.mjs @ifc-lite/rattle-linux-x64 --execute
   ```

The next release then publishes the package without a token. Merge soon after: npm drops a new trusted publisher that has not published within 2 days.
