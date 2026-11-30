# Mini app document databases

Any v3 mini app can keep JSON documents across devices. Nextbrowser provisions one private database per signed-in account and installed app identity on its first successful write. The app chooses collection names and document contents. Nextbrowser supplies the account, app identity, server address and credentials. Use matching development desktop and server builds.

## Connect your mini app

In a matching desktop build, open **Extensions → Skills → Utilities → Mini App Builder** and select **Run** to build and connect a package with the agent. The same package can be installed from **Extensions → Mini Apps → Install from file**.

Start with a [v2 mini app package](https://github.com/0nliner/kanban-mini-app/blob/main/docs/mini-apps-v2.md). Set these fields in your package and keep its HTML, tool declarations and other required fields.

```json
{
  "apiVersion": 3,
  "permissions": ["sync"],
  "syncProvider": "nextbrowser"
}
```

Use the guest's own `POST /sync` endpoint. This example creates a task, synchronizes it and reads it back. A different mini app can use the same collection and UUID in its own database.

```js
async function tasks(action, args = {}) {
  const response = await fetch("/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...args, collection: "tasks", action }),
  });
  if (!response.ok) throw new Error("Document operation failed");
  return response.json();
}

const id = crypto.randomUUID();
await tasks("put", { id, version: 0, localEdit: null, value: { title: "Send invoice", done: false } });
await tasks("sync");
const task = await tasks("get", { id });
await tasks("put", { id, version: task.version, localEdit: task.localEdit, value: { ...task.value, done: true } });
await tasks("sync");
```

On another device, sign in to the same account and install the same publication. For file imports, install the identical package on both devices. Nextbrowser binds imports to their complete package digest and verified catalog installations to their publication. Run `tasks("sync")`, then `tasks("list")` to discover document IDs. Each device using an external provider needs its own device grant.

## Guest API

Collection names match `^[a-z][a-z0-9_]{0,31}$` and default to `documents`. Each action operates on one collection. Request sync on open, after an edit and when connectivity returns for each collection your app uses.

| Action | Extra arguments | Result |
| --- | --- | --- |
| list | offset (default 0) | Up to 32 IDs with versions and status, ordered by ID |
| get | id | Current document or null |
| put | id, version, localEdit, value | Locally queued document, including its new localEdit |
| sync | none | Push edits and pull a consistent collection snapshot. Returns synced, pending and conflicts |
| resolve | id, version, localEdit, value | Queue a resolution after presenting both versions |

A document has `id`, `version`, `localEdit`, `status` and `value`. A conflict adds `remoteValue`. Present both values, then send the chosen value with the current version and localEdit from get. Use JSON null as a versioned tombstone to delete. Retry network failures with backoff. Run another pass if pending is positive. A queued edit survives closing the app. Display success after the provider acknowledges the edit. UI and WebMCP tools should call the same functions.

## Hosted endpoint

The host calls `GET` and `PUT /v1/mini-app-sync/{space}/collections/{collection}` over HTTPS. The shorter `/v1/mini-app-sync/{space}` selects the default collection. The host derives space from the installed package identity. The server takes the account UUID from the verified bearer credential and requires the same UUID in `X-Nextbrowser-Account`. The Nextbrowser host retains the account credential. A guest receives access through its bound app session. Administrative tools holding a full account credential have the access of that account.

GET returns `{"records":[{"id":"…","version":1,"value":{}}]}`. PUT accepts `{id,baseVersion,operationId,value}`. The server commits the document and operation receipt in one transaction. An identical retry of the most recent operation returns the same version. A stale revision or reuse of that operation ID with different bytes returns 409. A quota violation returns 413. Each account has up to 16 app databases. Each database holds up to 128 documents across all collections, including tombstones, at 16 KiB per JSON value.

## When sync is paused

If a sync request returns 429 or 503, wait for the seconds in `Retry-After` before retrying. The desktop enforces the pause across this app's collections on that device. Local edits stay queued. Group edits into one sync pass and avoid overlapping calls. A 413 indicates a document size or storage quota limit. Retrying the same oversized write consumes more requests.

For a catalog publication, its owner can open **Extensions → Mini Apps** to see the latest sync warning for each affected app, its time and a suggested fix. This view refreshes once a minute while open. File imports have no catalog publisher. A service provider can configure a private publisher webhook for its own app space.

## Operate Nextbrowser hosting

Build the backend with document sync support. Set `MINIAPP_SYNC_DATA_DIR` to an absolute private directory on a persistent local disk. The included backend container runs as UID/GID 10001. For example, create the host directory with `install -d -m 0700 -o 10001 -g 10001 /srv/nextbrowser/miniapp-data`, bind-mount it at `/var/lib/nextbrowser/miniapp-data` and set the variable to that container path. Route HTTPS requests for `/v1/mini-app-sync/` to this backend. An unset variable disables these routes.

The reference server stores one bbolt file at `<data>/<account UUID>/<space>.db`. Each collection is a bucket of versioned JSON documents. A small per-account catalog enforces the database quota. Use one storage host per data root and route both devices to it. A build machine works if its service has a persistent volume outside build workspaces, inaccessible to build jobs. Use an encrypted volume and encrypted backups for confidential data. Stop the service to take a consistent directory backup, restore it with the same ownership and permissions, then restart. The service can read document contents.

## Run your own service provider

A provider may use any document engine that implements the wire contract, including MongoDB with a database per account and app. The reference provider runs the same database implementation as the hosted endpoint. It only needs a local disk, a TLS certificate and a device grant file.

1. From the backend repository run `go build -o miniapp-sync ./cmd/miniapp-sync`. Create a private data directory owned by the service user.
2. For each device, generate a random token and compute its SHA-256 digest. Use a private shell with tracing disabled, for example `token=$(openssl rand -hex 32)` and `printf %s "$token" | openssl dgst -sha256`. Give the raw token to the device via a secret manager.
3. Put the digest, the customer's Nextbrowser UUID, the 64-character app space and an expiry in a private JSON file. Obtain the space for a file import with `node scripts/mini-app-sync-space.cjs package.nbmini.json` in the desktop repository. For a catalog install, pass the verified publication ID as the second argument.
4. Start the binary with the following arguments. Use a certificate trusted by the desktop for the provider hostname. Set up a TLS reverse proxy on port 443 or specify the HTTPS port in the registered origin.

```sh
./miniapp-sync -listen 127.0.0.1:8443 -data /srv/miniapp/data \
  -grants /etc/miniapp/grants.json -cert /etc/miniapp/server.crt -key /etc/miniapp/server.key
```

Example `grants.json` shape (replace all placeholders before starting):

```json
[{"owner":"<customer UUID>","space":"<app space>","tokenSHA256":"<64 hex digits>","expires":"<RFC3339 timestamp>"}]
```

5. Set `syncProvider` in the package to a provider ID such as `company-sync` before calculating its space. On each desktop add this entry to the JSON array in `mini-app-sync-providers.json` under Electron's userData directory. Set the named environment variable for the Nextbrowser process to that device's raw token and restart the desktop.

```json
[{"id":"company-sync","origin":"https://sync.example.org","owner":"account/<customer UUID>","space":"<app space>","tokenEnv":"NEXTBROWSER_SYNC_TOKEN_COMPANY"}]
```

The desktop connects only to the registered HTTPS origin and refuses redirects. The provider rejects expired tokens and mismatched account or app bindings. To revoke a device, remove its grant and restart the reference provider. A provider with an existing login service can reuse `pkg/miniappsync.Register` with its own credential verifier.
