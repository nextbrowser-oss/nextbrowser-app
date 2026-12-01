---
name: mini-app-builder
description: Create, package, install and connect Nextbrowser mini apps, including private document sync and agent tools.
---

# Build and connect a Nextbrowser mini app

Create a single UTF-8 `.nbmini.json` with inline HTML, scripts and styles. Use the [authoring contract](https://github.com/0nliner/kanban-mini-app/blob/main/docs/mini-apps-v2.md) for manifest fields. In a desktop checkout use `docs/mini-apps.md` and the example packages. Give the app a stable lowercase ID and declare the full list of WebMCP tool names. Register the same names with `document.modelContext.registerTool` at startup, even in the empty state. Each tool needs a description, an object input schema and an execute handler. UI actions and agent calls should invoke the same functions and return the saved IDs and versions.

Choose storage for the requested behavior. For device-local data use v2 with the storage permission. Read `GET /state`, then `PUT /state` with the returned revision. Reload and reconcile on 409. For cross-device data use a sync-capable v3 build, `permissions: ["sync"]` and `syncProvider: "nextbrowser"`, or the operator-registered provider ID. Keep credentials outside the package.

Send JSON actions to the guest's own `POST /sync`. A first write is `{action:"put", collection:"tasks", id:crypto.randomUUID(), version:0, localEdit:null, value:{title:"Draft"}}`. Use get before subsequent edits. A put queues a local edit. Call sync once per collection on open, after a group of edits and on reconnect. Coalesce overlapping calls. On throttling or temporary unavailability use backoff and respect Retry-After when available. Show pending status until acknowledged. On conflict present the local and remote values before resolving. Use a null tombstone for deletion. For provider grants, scope and limits see `docs/mini-apps-record-sync.md` or the [development guide](https://adde8653.nextbrowser.pages.dev/docs/mini-app-sync/).

Install via **Extensions → Mini Apps → Install from file**. Verify through the normal agent tools: list_apps, list_app_tools, then call_app_tool using the returned instance and JSON-encoded arguments. Check that a saved edit appears in the UI. For sync, read it on a second profile for the same account and publication. For local imports both devices need the identical file. Publishing is a separate action through **Publish mini app** when requested. A verified catalog publication preserves its space across upgrades. Check publisher warnings in Mini Apps on builds supporting sync protection.
