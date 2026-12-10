# Navigation catalog Worker

The navigation page authenticates visitors and administrators against this Worker. A single SQLite-backed Durable Object stores the ordered catalog, category definitions, revision and 24-hour sessions. The original KV namespace supplies the initial data.

## Deployment

Run Wrangler from `nav/cloudflare-worker` in the Cloudflare account that owns the navigation Worker. Keep the existing Worker name, KV namespace ID and Durable Object binding when upgrading an existing installation. For a separate installation, create a KV namespace with `npx wrangler kv namespace create SITES` and enter the returned ID in `wrangler.toml`.

1. Back up the existing KV catalog privately. If this installation used only the static page or browser storage, prepare its initial catalog **before the first authenticated catalog request**. See the [private migration instructions](tools/README.md). A missing KV key uses the optional `INITIAL_CATALOG` secret. If both sources are absent, the new catalog starts empty with four default categories.
2. Set fresh credentials on the Worker. The previous site published its client-side passwords. Pick different visitor and administrator passwords and use Wrangler's interactive prompts.

   ```sh
   npx wrangler secret put ADMIN_USERNAME
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put VISITOR_PASSWORD
   ```

3. Deploy the Worker with its Durable Object migration, then publish the corresponding navigation page. The route in `wrangler.toml` serves the Worker at `/nav/api/*` on the webpage’s hostname. For a separate installation, update the route pattern and zone to match that site.

   ```sh
   npx wrangler deploy
   ```

The first authenticated catalog read or write imports KV key `sites` when present, including an intentionally empty array. A missing key falls back to the private seed. The import runs once and leaves the KV source intact. A malformed source returns HTTP 503 with the invalid field or data type so an operator can correct it and retry. Legacy category labels are normalized to IDs. An original default card keeps its corresponding special cover even after reordering. Custom cards keep explicitly assigned covers.

After migration, edits go to the Durable Object. The old KV key is a snapshot from before migration. Switching back to the previous Worker would serve that snapshot. The previous public repository history and independently hosted assets may still be accessible.

## API

All routes return JSON with `Cache-Control: no-store`. Protected requests use the header `Authorization: Bearer <token>`.

| Method and route | Request | Result |
| --- | --- | --- |
| POST /visit | `{ "password": "…" }` | Visitor token in `{ "token": "…" }` |
| POST /auth | `{ "username": "…", "password": "…" }` | Administrator token in the same format |
| POST /cover | Admin token | Accepts a page URL in `{ "url": "…" }` and returns its declared preview images first, followed by images labeled as a logo or masthead. |
| GET /sites | Either token | `{ "sites": [...], "categories": [...], "revision": 0 }`. Visitors receive unrestricted sites with normal covers. |
| POST /sites | Administrator token and the edited catalog with its last observed revision | `{ "revision": 1 }` after an atomic save. An outdated revision returns HTTP 409. Reload before reapplying the change. |
| POST /logout | Either token | `{ "ok": true }`. The token is immediately revoked. |

Revisions are nonnegative integers. Site order and category order follow the submitted arrays. A site has `id`, `name`, `url`, `description`, `category` (category ID), `imageUrl`, `isRestricted` (boolean), and optional `specialImageUrl`. A category has `id`, `label`, and a Font Awesome `icon` such as `fas fa-star`. Invalid submissions return HTTP 400 with a field name. Missing or expired sessions return HTTP 401. A visitor write returns HTTP 403.

Links accept HTTP(S) URLs. Cover fields also accept local image paths and base64 raster images. Catalog requests are limited to 25 MiB including JSON overhead. Large catalogs with embedded uploads use multiple SQLite rows. Prefer external cover URLs for smaller transfers.

## Local verification

From this directory run the tests with Node.js 24 or later. Tests exercise the HTTP routes and catalog SQL using an in-memory SQLite database and a local KV fixture.

```sh
node --test
```
