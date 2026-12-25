# Kallamo Companion Beta for Windows x64

Community preview 2.0.3-beta.2 combines official Kallamo 2.0.3, the optional v1 bridge and Companion 0.1.0. It excludes the personal fork’s narrative changes. The Windows installer is unsigned. Verify its SHA-256 digest against the published checksum before running it.

## Install and pair

1. Run `Kallamo-Companion-Setup-2.0.3-beta.2.exe`. Keep the separate installation folder. Start **Kallamo Companion Beta** from the Start menu.
2. The beta starts with its own example data. Use a sample workspace or import a copy through Kallamo. Configure a model profile if you want to generate a reply. Keep the desktop app open while using the phone.
3. Go to **Settings → About → Kallamo Companion**. Choose your PC’s private Wi-Fi or Tailscale IPv4 address and select **Save bind**. Port 47343 is the default. The initial address 127.0.0.1 works on the PC only.
4. Enable the bridge. On the phone, visit `http://<PC-address>:47343/` in a browser. Use the same trusted network or tailnet. No phone installer is required.
5. Choose **Pair new device** on the desktop. Enter the one-time code in the phone browser within five minutes. Creating a new code replaces the previous one.

## Access and privacy

A paired browser can read and edit workspace data and use configured model services. Plain HTTP does not encrypt traffic. Prefer Tailscale for remote access. Avoid public Wi-Fi and never forward the port through your router. Keep firewall access limited to the trusted network or device. Do not share pairing codes, tokens or screenshots containing them.

The desktop holds provider credentials. Browser storage holds the device token. You can revoke it under **Paired devices**. Disabling the bridge closes the listener. Revoke devices separately to prevent them reconnecting later.

## Troubleshooting and removal

- If the phone cannot connect, check the PC address, network, firewall and port. A second bridge on that address may already be using 47343. Choose another port and update the bookmark.
- A new address, protocol or port needs its own browser pairing. Request a fresh code if the old one expired.
- An empty or unfamiliar library usually means you’re seeing the separate beta profile. The installer does not migrate your normal workspace database. Never point both apps at the same live database.
- Use Windows **Installed apps** to remove **Kallamo Companion Beta**. Its profile stays in `%APPDATA%\Kallamo Companion Beta`. The official installation, profile, shortcuts and file associations are separate. Install future beta versions manually.
- To return to official Kallamo, close the beta and open the regular app. Changes made in the preview do not sync to the official profile.

## For developers

The source patch targets the exact official v2.0.3 tree. It includes the browser source and bridge hooks while retaining the host application's identity and update settings. Apply it only to a clean source checkout. Building the patched source uses the host's normal profile, so use a disposable account for testing. Use the beta installer for side-by-side use.

```sh
git apply --check Kallamo-Companion-Bridge-2.0.3-beta.2.patch
git apply Kallamo-Companion-Bridge-2.0.3-beta.2.patch
npm ci
npm --prefix companion ci
npm run build
```

In the source archive, see `docs/companion-bridge.md` for the API and `docs/companion-maintenance.md` for build and release checks.
