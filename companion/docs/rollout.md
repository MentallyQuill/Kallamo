# Companion rollout and rollback

1. Copy the bridge’s `docs/companion-openapi.yaml` into `docs/`. Run `npm run contract:sync`, review the diff and run `npm run contract:check`.
2. Enable the bridge in visible Kallamo settings. Pair one browser and verify health/capabilities.
3. Update the source snapshot in the desktop checkout and build the preview as described in its bridge guide.
4. Verify phone layout, chat streaming, scene/cast editing, reconnect, and offline drafts over LAN and Tailscale.
5. Roll back by disabling `companion.bridge.enabled` in Kallamo. The listener closes without cancelling generation or changing workspace data. Re-enable to create a new event epoch and resynchronize browsers.

Contract changes are additive within `/api/v1`. Deprecated routes remain for one companion release cycle. Attachments, review actions, full area editors, multi-device sessions, WebSocket transport, and native wrapping remain later phases.
