# Mini Apps: portable data and service connections

Status: design proposal, 2026-11-30. For the implemented subset and its wire format, see the [personal record sync profile](mini-apps-record-sync.md). This document proposes a
versioned extension to the [Mini Apps v2 standard](mini-apps.md); it does not add
capabilities to current packages or authorize a production deployment.

## Outcome and compatibility

A person can install a mini app on a second computer, sign in, select the same
data space, and continue their work. The app can use Nextbrowser-hosted data or
its service provider's backend. The host owns connectivity, credentials, local
durability and synchronization. UI gestures and WebMCP use the same app logic.

Keep v2 and its 128 KiB `/state` contract unchanged. Introduce the new manifest
fields under `apiVersion: 3` only after implementing the host, server and
conformance checks. Current v2 installers must reject such a package clearly.
Do not synchronize existing local state or migrate installations automatically.

## Three data modes

| Mode | Source of committed shared data | Offline behavior |
| --- | --- | --- |
| Local | Host's local database | Fully local; no cross-device sync |
| Nextbrowser data | Nextbrowser sync service | Durable local writes and queued changes |
| Provider data | Provider's account and backend | Depends on the provider's declared protocol |

A provider can implement the portable sync protocol below, or expose an online
service API through a reviewed host adapter. A generic REST or MCP endpoint is
not automatically a sync provider. An online adapter must not advertise offline
writes or replay arbitrary service actions after reconnecting.

There is one selected source of truth per data space. Provider-backed records
must not also be mirrored into Nextbrowser cloud by default. Installing an app,
connecting a provider, and sharing a data space are separate actions.

## Proposed package declaration

This is a manifest fragment, not an installable v2 package:

```json
{
  "apiVersion": 3,
  "permissions": ["data", "sync"],
  "data": {
    "schemaVersion": 1,
    "collections": ["nodes", "blocks", "attachments"],
    "providers": ["local", "nextbrowser", "pab"],
    "defaultProvider": "local"
  },
  "services": [
    { "id": "pab", "registryId": "pab-knowledge", "protocol": "nb-sync/1" }
  ]
}
```

`data` grants access only to the selected app-owned data space. `sync` lets the
user connect that space to an approved remote provider. Attachments require a
separate `attachments` permission if the app uploads or downloads file bytes.
Neither permission grants arbitrary network access, disk paths or desktop IPC.
The host validates collection names, schema versions, declarations and limits.

Service metadata comes from a versioned, reviewed registry, bound to the
publisher and app. It specifies HTTPS origins, OAuth issuer/audience, public
client registration, supported operations and capabilities. The package
references this entry; an import cannot silently register a privileged backend.
Self-hosted services need a separate host-controlled registration and consent
flow with the same checks. Changing an origin or scope requires new consent.

## Identity and consent

The remote namespace is `(publisher_id, app_id, space_id)`. The authenticated
principal's membership determines access. The host derives the app binding
from the trusted installation; the package cannot supply a customer ID, token,
publisher identity or filesystem location. Locally bind data to the signed-in
account, trusted installation, selected space and provider connection.

`space_id` is a stable remote ID, independent of a device's workspace directory
or installation ID. Each local workspace explicitly links to a data space;
the second device lists accessible spaces and selects the existing one. A
`device_id` identifies a device instance, not an account or authorization grant.
Use a fresh device ID after cloning a profile or restoring a machine image.

File imports must not inherit a catalog publisher's cloud namespace by matching
its textual app ID. Verified updates retain the approved binding. Local data
imports and provider changes show their destination and preserve an export.

For Nextbrowser data, use the existing Nextbrowser account and server-validated
space membership. For provider data, authenticate to that provider with native
OAuth Authorization Code + PKCE in the external browser; validate state,
issuer and redirect binding. Keep refresh/access tokens in the host's OS-backed
secure storage. Tokens and login passwords never enter the package, tool
results, logs, exports, sync records or another device. Each device authorizes
separately. A provider without native OAuth needs an explicitly reviewed auth
adapter; a shared root/admin credential is not an acceptable user identity.

Disconnect stops work, revokes the remote grant where supported, and offers an
explicit choice about retained local data. Uninstall is not cloud deletion.
Signing out freezes pending work under the old account; it cannot be replayed
under the next account. Revoked devices lose server access immediately; data
already cached offline cannot be remotely erased while that device is offline.

## Host API and local data

The sandbox retains `connect-src 'self'`. Add host-served routes for declared
data and service operations; the main process performs authorized networking.
Use one tested repository for the full app, widgets and agent calls. The
following routes are proposed and do not exist in v2:

| Host route | Purpose |
| --- | --- |
| `GET /data/context` | Selected space, provider, supported capabilities, limits and status |
| `POST /data/query` | Page records using validated collection/filter/cursor inputs |
| `POST /data/transaction` | Atomically save record changes and durable outgoing operations |
| `GET /data/conflicts` | Page unresolved local/remote versions |
| `POST /data/resolve` | Resolve a conflict against its current server version |
| `GET /sync/status` | Last acknowledgment, queue length, errors and conflicts |
| `POST /sync/request` | Request a sync pass; return its state, not an unverified success |
| `POST /service/call` | Invoke a declared online adapter operation with validated arguments |

Host-owned connect/disconnect/space-selection controls must remain available
even if an app fails to load. Apps can request that the host show those controls;
they cannot complete consent themselves. The same controls can be reached by
agent tools, but human browser consent remains human consent.

Store records, server base versions, conflicts, cursor and an outbox in a local
SQLite database. Commit an edit and its outbox entry in one transaction before
reporting `savedLocally`. Distinguish these user-visible states:
`savedLocally`, `pending`, `synced`, `conflict`, `offline`, `authRequired`,
`quotaExceeded`, `error`. Only `synced` means the server acknowledged the edit.
An online-only adapter reports success after the provider confirms persistence.

The old `/state` can retain device preferences during migration; it is not the
cross-device database. Do not synchronize access tokens, selected tabs, pane
sizes, machine paths or unsent chat text as document data.

## Portable provider protocol: nb-sync/1

Both Nextbrowser-hosted storage and conforming external providers expose the
same semantics. Providers may implement a different internal schema. Proposed
operations, relative to the registered HTTPS service base:

| Operation | Required behavior |
| --- | --- |
| `GET /capabilities` | Protocol/schema versions, auth, operation/record/blob limits, offline support |
| `GET /spaces` | Page spaces the authenticated principal can access |
| `POST /spaces` | Explicitly create a space with the requested access policy |
| `GET /spaces/{id}/snapshot` | Page a consistent snapshot with a stable snapshot token and cursor |
| `GET /spaces/{id}/changes?cursor=...` | Page committed changes after an opaque cursor |
| `POST /spaces/{id}/transactions` | Atomically validate, apply and acknowledge one bounded batch |
| `GET /spaces/{id}/transactions/{operation_id}` | Read the original transaction result after an uncertain response |
| `POST /spaces/{id}/devices/ack` | Acknowledge an applied cursor for retention management |

Snapshot pagination must read the same committed view. Return a cursor for that
view and pull later changes from it. Expired cursors return `resetRequired`;
the client rebases from a fresh snapshot while retaining pending changes.
Opaque cursors are scoped to the space and ordering, never wall-clock times.

Example transaction envelope (opaque IDs and versions are illustrative):

```json
{
  "operationId": "6bdece65-e40c-4e58-ad36-687c08e1e315",
  "deviceId": "device-a",
  "schemaVersion": 1,
  "changes": [
    {
      "collection": "blocks",
      "id": "block-1",
      "baseVersion": "record-v7",
      "kind": "put",
      "value": { "nodeId": "node-1", "type": "paragraph", "content": "Updated text" }
    }
  ]
}
```

`baseVersion: null` means create-if-absent. Existing records require their last
acknowledged opaque server version. `kind: "delete"` creates a tombstone using
the same precondition. Restore is an explicit versioned operation. Every
record belongs to the space in the URL; cross-space references are rejected.

The server authorizes each request and executes the entire batch, change log
append and idempotency result in one database transaction. Reusing an operation
ID with an identical request returns its original result; reusing it with a
different request fails. Validate idempotency before testing already-applied
version preconditions. Advertise and enforce a retry/receipt-retention window;
the client must not replay an uncertain expired operation as a new operation.

An acknowledgment includes the operation ID, resulting record versions and a
server change cursor. The client marks a transaction acknowledged durably.
If a local record changed again while the request was in flight, retain the
new local edit and rebase the next queued operation on the acknowledged version.
Serialize dependent writes; an offline chain is not sent with identical stale
base versions. Writes to unrelated records can proceed independently.

Atomic batch conflicts return current server versions and leave the whole batch
unapplied. Retain both local and remote values; never silently choose the last
device clock. A coarse first version may conflict at record/block level. Shared
character-by-character editing with a CRDT is a separate negotiated feature,
not an automatic consequence of this protocol. HTTP conditional-write adapters
can use ETags/If-Match and map a failed precondition to this conflict model.

Treat push/SSE/WebSocket notices as hints to pull the committed change log.
Reconnect with bounded exponential backoff and jitter. Deduplicate notices and
changes, apply records and advance the cursor atomically. Never advance beyond
changes that were not applied. Notifications are not the durable change log.

Retain tombstones until active device leases have acknowledged the deletion
and the retention window passes. Devices beyond the supported offline window
must reset their snapshot. Rebase stale local puts as explicit conflicts with
deletions; an absent row must not resurrect a deleted record automatically.

## Attachments, limits and migrations

Keep file bytes outside records. Use a provider blob flow with upload session,
size/type/checksum validation and explicit finalization before referencing a
blob. The host streams authorized bytes through its own origin; providers do
not get to turn the host into an arbitrary URL fetcher. Garbage collection
respects live references, tombstones, undo retention and incomplete uploads.

Capabilities must specify numerical record, transaction, space, blob and paging
limits. These need load testing before selecting production values. The host
and server enforce the same values and return actionable quota errors. The new
data contract does not change the 256 KiB executable package limit by itself.

Negotiate schema support before writes. A client that cannot read the selected
schema opens read-only and explains the required update. Migrations have an ID,
source/target version and a server-controlled lock or compare-and-swap; repeated
runs are safe. Preserve a recovery snapshot. Do not execute downloaded migration
code in Electron. The initial release should ship reviewed migrations for the
supported app schemas; a general author migration mechanism needs separate work.

## Implementation through Nextbrowser

Reuse the Nextbrowser account and authorization boundary. A Go sync service can
run behind that backend's gateway, with PostgreSQL for spaces/membership,
records, commit-ordered changes, device acknowledgments and operation receipts.
Use object storage for attachments. Redis is optional for notifications/rate
limiting; durable state and delivery correctness must not depend on Redis.

Suggested server tables: `miniapp_spaces`, `miniapp_space_members`,
`miniapp_records`, `miniapp_changes`, `miniapp_operations`, `miniapp_devices`,
`miniapp_blobs`. Use tenant-scoped indexes and authorization on every operation.
Ensure commit-ordered cursors per space (for example, a locked space sequence
allocated in the same transaction); an independently allocated global sequence
alone does not guarantee committed changes cannot be skipped during a race.

The host adds a local data repository, durable outbox, provider drivers,
credential manager and sync worker. The server can initially be a separate
container/database on a prepared machine. Keep auth identity, memberships and
provider credentials distinct; do not create a parallel password-based user
system just for sync. TLS and encrypted storage/backups are baseline protections;
end-to-end encryption is not claimed by this proposal.

Production prerequisites: a persistent supported OS, DNS/TLS, authenticated
ingress, persistent database volumes, database migrations, off-host backups,
tested restore, monitoring, quotas and a staged rollout. Hardware capacity alone
does not establish production readiness. Keep build-runner workloads isolated
from service data and credentials if one machine serves both purposes.

## Implementation through a service provider

A conforming provider implements nb-sync/1 plus native-app OAuth. Its database
and business rules remain authoritative, and Nextbrowser uses the same local
repository/sync worker with the provider driver. An SDK and conformance suite
should cover auth isolation, transactions, conflicts, snapshots and retention.

For PAB, retain `/api/kb` as the business API, add a transactional sync adapter
around its service layer, and introduce record versions, durable deletions and
a committed change log. Every writer, including the existing admin UI, assistant
and MCP, must enter the same version/change-log transaction. Otherwise changes
outside the mini app will be lost to sync. Retain per-user `kb.view`/`kb.manage`
checks; the current shared-admin MCP credential must not be repurposed as a
multi-user sync authorization model.

If a provider only supplies REST/MCP, implement a named, reviewed online adapter
with typed actions and provider-side validation. Store ordinary cached reads
only if permitted. Start with online writes, explicit timeout reconciliation
and no offline replay. Promote to portable synchronization only after the
provider supports idempotency, versions and reliable incremental reads.

## Knowledge Base as the first client

Use stable IDs for nodes and blocks. Preserve unknown block payloads for safe
round trips and show unsupported blocks read-only. Keep document properties,
text blocks and attachments separate so different-block edits can avoid
unnecessary conflicts. Local UI state such as expanded tree items stays local.

Structural operations need domain validation at the authority: prevent tree
cycles, handle siblings' ordering atomically, copy full subtrees and archive or
restore their descendants consistently. A generic JSON store cannot infer these
invariants. Add a reviewed Knowledge Base domain handler/validator for hosted
storage; PAB enforces them in its service layer. Use a versioned tree-metadata
guard or equivalent serialization for concurrent structural operations.

Expose the same app actions to UI and WebMCP. Add sync-status/conflict tools if
those outcomes are visible in the UI. Report local persistence separately from
remote acknowledgment. First conformance client: two independent devices, one
space, node/block editing and offline recovery. Character-level collaborative
editing and syncing all Nextbrowser workspace settings are separate projects.

## Delivery and conformance

1. Review/finalize this contract and capability/version strategy.
2. Build host local data storage and explicit v2 import with rollback/export.
3. Implement Nextbrowser sync service, authentication and reference provider.
4. Add provider registration/OAuth, typed adapters and a provider SDK.
5. Adapt Knowledge Base; publish the protocol after the independent-device suite passes.

Required checks: UI-to-agent and agent-to-UI round trips; two independent device
instances; changes while offline; app/host crash between local commit and send;
server commit followed by dropped response; duplicate/reordered requests;
concurrent edits and tree moves; late local edits during acknowledgment;
archived/deleted records after a long offline period; paged snapshot under writes;
cursor expiration; account/space switching; revoked membership/token; malicious
app-ID impersonation; unsupported schema; migration retries; quota/blob errors;
provider outage; and backup restore. Verify no silent data loss or duplication.

## References

- [Current v2 contract](mini-apps.md)
- [Current sandbox and built-in bridges](../electron/mini-apps/host.cjs)
- [Current package validator and local JSON store](../electron/mini-apps/store.cjs)
- [Existing native OAuth bridge](../electron/mini-apps/swipeforge.cjs)
- [RFC 8252: OAuth 2.0 for Native Apps](https://www.rfc-editor.org/rfc/rfc8252.html)
- [RFC 9110: conditional writes](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match)
