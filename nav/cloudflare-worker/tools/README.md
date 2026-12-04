# Recover the legacy catalog

Use this helper when the old deployment used the hard-coded page or a device's saved catalog and the Worker needs an initial catalog. An existing KV site list takes precedence. See the [Worker deployment guide](../README.md).

From `nav/cloudflare-worker`, pipe the default catalog directly into the Worker secret. The Python helper reads the original page from your local Git checkout. Only Wrangler contacts Cloudflare.

```sh
python3 tools/legacy_seed.py | npx wrangler secret put INITIAL_CATALOG
```

The default seed preserves the 12 original cards in page order, including their IDs, category spellings, labels, descriptions, restrictions, and relative cover paths. A checkout with the original commit is required. The old public Git history still contains the original destinations and previously committed credentials. Set fresh Worker passwords.

## Recover a device's edits and custom categories

On the old page's origin, before the browser storage is cleared, use the browser's developer console to save just the two catalog keys to a local download. Keep this file outside the website and repository.

```js
const sites = localStorage.getItem("sites");
if (sites === null) throw new Error("This browser has no saved sites.");
const categories = localStorage.getItem("categories");
const blob = new Blob([JSON.stringify({ sites, categories })], {
  type: "application/json",
});
const link = document.createElement("a");
link.href = URL.createObjectURL(blob);
link.download = "legacy-catalog.json";
link.click();
setTimeout(() => URL.revokeObjectURL(link.href), 1000);
```

Supply the download's private path when setting the secret.

```sh
python3 tools/legacy_seed.py --export ~/Downloads/legacy-catalog.json | npx wrangler secret put INITIAL_CATALOG
```

The helper accepts a site array or an object with `sites` and optional `categories`. Both object fields may contain arrays or the JSON strings from local storage. It preserves site fields and includes category names from both the saved selector and the site records. Unrelated local storage keys are excluded. The legacy selector stored category names only.

For a backup too large for a Worker secret, use the existing KV migration path. On a fresh installation with **no** `sites` key, write the helper output to a private temporary file outside this repository and import it with `npx wrangler kv key put sites --binding SITES --remote --path /private/path/to/seed.json` before the first catalog request. Confirm the target namespace and back up its contents first. The migration preserves an existing empty catalog.
