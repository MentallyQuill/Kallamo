# Kallamo Companion Bridge

The Companion bridge runs inside Kallamo's Electron main process. It is disabled by default and can be enabled in **Settings → About → Kallamo Companion**.

## Build from source

This integration targets official Kallamo v2.0.3 (5bf4f66). The `companion/` directory is an exact source snapshot of [Kallamo Companion 0.1.0](https://github.com/MentallyQuill/Kallamo-Companion/tree/ba0695ec167ab744593ad9253689a5de5d6c47e9). No second checkout is required. Use Node 24 and npm 11.

```sh
npm ci
npm --prefix companion ci
npm test -- tests/companion tests/renderer/companion-session.test.ts
npm --prefix companion test
npm run build
```

The desktop build checks the API manifest, compiles the web project into `dist/companion/`, compares both OpenAPI files and verifies the service worker asset list. For a new client version, replace the snapshot from a reviewed Companion source commit, update this pin and the OpenAPI contract together, then rerun the checks. Never include node_modules or dist in the snapshot.

## Connection

- Development defaults to `127.0.0.1:47343`.
- Pair a browser using the one-time code shown in Companion settings.
- The browser stores the raw device token. Kallamo stores only its SHA-256 hash and device metadata in `companion.devices`.
- LAN and Tailscale connections use the same API. Use HTTPS/Tailscale Serve when installable PWA behavior is required.

## Operation

- REST commands use `/api/v1`; events use fetch-based SSE at `/api/v1/events`.
- The main-process session store is shared by desktop IPC and browser events. Desktop-originated events are not reapplied by the renderer.
- Generation runs remain in `workflow-runner.js`. The bridge only correlates run IDs, streams events, and exposes bounded snapshots.
- `allModelCallsComplete` includes applicable scene and story passes. Pending review is reported separately.
- Disable the bridge to stop new requests and close SSE clients. Active generation and workspace data are not changed.
- `GET /api/v1/preferences` exposes font family and size, layout, accent, blur, dialogue highlighting, code theme and line numbers. Workspace summaries include user and AI bubble opacity. A `preferences.changed` event for `__bridge__` refreshes global appearance. A workspace-specific event refreshes workspace settings. Neither event carries provider credentials or advanced settings.
- Location options are available at `/api/v1/workspaces/:workspaceId/locations`; character and location reads use anchored cursors.
- Event envelope revisions are bus-monotonic. Domain revisions remain in event data, and resync frames request a fresh snapshot after an epoch rollover.
- Disabling and re-enabling the bridge preserves the active run registry while rolling the event epoch; the run is re-bound to the new event bus.

## Security and recovery

- Paired browsers can read workspace messages and make model requests. Treat the device token like a password. Provider credentials stay on the desktop. Plain HTTP does not encrypt tokens or content. Use a trusted private network or a Tailscale connection and never forward this port to the public internet.
- Media uses short-lived HMAC-signed URLs and only known workspace-owned image files.
- Reconnect with `Last-Event-ID`. A new bridge epoch triggers a full snapshot resync.
- Rotate or revoke devices from Companion settings or the browser device contract. Raw tokens are never written to Kallamo's settings.
