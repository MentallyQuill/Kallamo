# Kallamo Companion

Browser-based companion PWA for the Kallamo desktop application. Kallamo remains the owner of workspaces, SQLite, AI profiles, model calls, and Narrative State.

## Compatibility

Use the [Companion Bridge build](https://github.com/MentallyQuill/Kallamo/tree/companion-bridge) based on Kallamo 2.0.3. The official 2.0.3 installer does not include the bridge. The beta has a separate desktop profile. Pair only on trusted networks. Plain HTTP carries both the device token and story content without transport encryption. Never forward the port to the internet.

## Development

Use Node 24. The checked-in OpenAPI snapshot makes this project buildable independently. To compare with another checkout, run `npm run contract:check -- --contract path/to/companion-openapi.yaml`.

```bash
npm ci
npm run contract:check
npm run dev
```

The Vite server proxies `/api` to `127.0.0.1:47343`. Enable **Settings → About → Kallamo Companion → Enable Companion bridge** in desktop Kallamo, then use **Pair new device** and enter the code in this app.

## LAN and Tailscale

The bridge binds to loopback by default. Set the desired LAN or Tailscale bind address in Kallamo's Companion settings. Use Tailscale Serve or another HTTPS endpoint for installable PWA behavior.

Open `http://<kallamo-host-lan-or-tailscale-ip>:47343` on the phone and enter the pairing code. Tap the pencil to change the suggested device name if needed. Companion uses the browser address automatically. A different host, port or protocol has its own pairing, so bookmark the address you use most often.

Once paired, tap the settings gear to see connection status, paired devices and appearance settings from desktop Kallamo. **Rotate key** replaces this browser's access key. **Disconnect** revokes access and requires a new code to reconnect. Manage other devices in desktop Kallamo.

## Workspaces

**Recent** shows the last updated workspace once at the top. **Name** switches to an alphabetical list. Desktop pins come first in the list. Search matches titles, workspace IDs and current scene locations. A Roleplay workspace opens its story thread, and a Standard workspace opens Chat.

The list uses the current location artwork when available, then the workspace cover, then Kallamo’s title-based contour pattern. Message counts include both threads, matching the desktop dashboard.

## Mobile chat

Tap the workspace title to switch areas or change experience mode. **Scene** opens the scene and changes panel. The message history scrolls separately from the composer, which follows the visible viewport as browser controls and the keyboard move.

The Roleplay sidebar shows the current location, cast and five recent entries with changes. Tap the status row for individual processing stages, or a turn to inspect its changes. **All turns** includes turns without changes. **Add** searches names and aliases. Each character’s **…** menu changes presence or removes them from the scene.

Desktop appearance settings control chat fonts, size, accent, blur, document or bubble layout, dialogue markers and color, code theme and line numbers. Workspace settings control message opacity. Companion bundles the three desktop font families locally. It refreshes display settings on connection, resynchronization and desktop preference events. The browser does not save a separate theme.

## Verification

```bash
npm test
npm run typecheck
npm run build
npm run contract:check
npx playwright install chromium
npm run test:e2e
```

The Playwright spec mocks the bridge API and covers pairing, chat, scene inspection, and offline draft preservation. Run it with Chromium installed (`npx playwright install chromium`).

The app restores workspace and area routes from browser history. Each tab shares one live event stream between navigation, chat and the scene panel. Reconnects use the latest event ID, and a bridge restart triggers a fresh snapshot. The scene panel loads characters, locations and turn history when opened. The service worker caches the app shell and icons, while `/api/` requests always bypass the cache.

## Expansion

The API client and event client are transport adapters. A native shell can wrap this PWA without changing workspace or narrative behavior. Writing, Worldbuild, Memory, Files, Configuration, attachments, and review actions remain capability-gated phases.
