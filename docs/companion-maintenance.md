# Maintaining the Companion beta

| Component | Release baseline |
| --- | --- |
| Desktop | Official v2.0.3, 5bf4f66 |
| Companion | 0.1.0, ba0695e |
| API | v1, 24 paths and 16 event families |
| Integration | companion-core, d996ae2 |
| Windows package | companion-bridge, 2.0.3-beta.1 |

The standalone Companion repository owns the web source. The desktop tree includes an exact snapshot under `companion/` so clean builds and patches work without a second checkout. Compare the result of `git rev-parse HEAD:companion` in the desktop repo against `git rev-parse HEAD^{tree}` in the web repo.

## Changing the base

1. Start from a reviewed release of Kallamo/Kallamo. Use the official tag rather than the personal fork’s main branch. Port only the integration delta from the previous official base to companion-core. Preserve upstream migrations, desktop behavior and packaging.
2. Review settings, session, message and workflow hooks against the new version. Check both disabled and enabled operation. Do not assume a cleanly applied patch implies runtime compatibility.
3. Update the OpenAPI snapshot and client together. Check the clean web build and tests. Refresh the desktop snapshot from the reviewed web commit using a Git archive, including tracked dotfiles. Compare the tree IDs and record the pin in the bridge guide.
4. Merge the reviewed integration into the preview branch. Keep the separate Windows identity, application data, updater policy and installer changes out of the integration delta. Update the two pinned commit IDs in `tools/export-beta.ps1`. Bump both package manifests, release notes and the compatibility table.
5. Run the workflow on Windows. Validate the source patch with `git apply --check --index` against an untouched checkout of the exact target tag. Check the verified installer on a clean Windows account before sharing it. Test firewall prompts and the actual phone route on the intended network.

## Local release checks

Use Node 24, npm 11, Windows x64 and a disposable Windows account. The smoke check opens a desktop window and pairs a local Chromium browser using a temporary database. A first launch may download the upstream local AI engine. The beta’s Electron settings and caches live under its own Windows profile.

```powershell
npm ci
npm --prefix companion ci
npm test -- tests/narrative/narrative-state.test.ts --testTimeout=60000 --hookTimeout=60000
npm test -- --exclude tests/narrative/narrative-state.test.ts --maxWorkers=4 --testTimeout=60000 --hookTimeout=60000
npm --prefix companion test
npm --prefix companion exec -- playwright install chromium
npm --prefix companion run test:e2e
npm run dist:beta
node tools/smoke-beta.cjs
./tools/export-beta.ps1
```

The 500-turn simulation has its own 35-second deadline, so the workflow runs its file separately to avoid contention with the other database-intensive tests. Both steps are required. The workflow builds artifacts on the preview branch. A tag matching `companion-v<package version>` creates a draft prerelease in the fork after all checks pass. Review the draft before publishing. Never upload an updater manifest to the official channel. Publish matching source, the integration patch and checksums alongside each installer.

To roll back, disable the listener and revoke the test devices. Close the preview and start the official app. Do not copy the preview database over the official one.
