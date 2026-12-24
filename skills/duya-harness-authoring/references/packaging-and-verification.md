# Packaging, installation, and verification

## Build the artifact

The installable unit is a directory, not the project root:

```text
artifact/
  duya-plugin.json   # entrypoint args point here: ./harness.mjs
  harness.mjs        # esbuild bundle of src/harness.ts (SDK included)
  tui.mjs            # esbuild bundle of src/tui.ts (if contributes.tui exists)
```

`package.json` → `npm run build` runs `scripts/build.mjs`, which:

1. deletes/recreates `artifact/`,
2. bundles `src/harness.ts` and `src/tui.ts` with esbuild (`bundle: true`, `format: "esm"`, `platform: "node"`, `target: "node22"`), so `@duya-ai/harness-sdk` and `@duya-ai/protocol` are embedded,
3. copies `duya-plugin.json`,
4. runs `validateArtifact()` and fails on errors.

Never install the project root: it includes `node_modules`, exceeds the 128 MiB / 4096-entry limits, and may contain symlinks. Never copy `node_modules` into the artifact; if a runtime import is missing, add it to the esbuild entry graph instead. Extra helper files (e.g. worker bundles) must be listed in the manifest with contained relative paths.

Install-time structural checks (mirrored by `scripts/validate.mjs`):

- `duya-plugin.json` parses and has `schemaVersion: 1`, `id`, `version`, `agent.name`, `agent.version`, `agent.protocol.id`;
- template-allowlisted trust tier (`in-process-trusted`), `entrypoint.program === "node"`, `entrypoint.args[0]` is a contained existing file;
- `contributes.tui.entry` and every `contributes.workerHarnesses[].entry` are contained and exist;
- regular files/directories only (no symlinks), ≤4096 entries, depth ≤32, ≤128 MiB.

## Install into Duya CLI/TUI

For v0.1.0-preview.1, select the standalone macOS/Linux CLI archive for your
architecture from the [official release](https://github.com/lava-chen/duya/releases/tag/v0.1.0-preview.1),
verify SHA256SUMS, and unpack into a disposable directory. This release tag is
not the CLI installer script's tagged download path. Do not use an identically
named Desktop GUI launcher from PATH. Windows Kernel startup is unavailable in
this preview. The terminal runtime comes from the archive:

~~~bash
DUYA_CLI_ROOT=/absolute/path/to/extracted/duya-cli
export DUYA_DATA_DIR="$(mktemp -d)"
duya_cli() {
  "$DUYA_CLI_ROOT/runtime/node" "$DUYA_CLI_ROOT/app/cli.cjs" "$@"
}
duya_cli --version
~~~

Before running the trust step, inspect the artifact and ask the user to approve
this exact code in the test profile. The test profile isolates Duya's state,
not arbitrary local Node execution. Use a disposable VM/container with
restricted mounts and network for stronger isolation. Configure an explicitly
approved model separately in that profile if the test requires one.


```bash
npm run typecheck
npm run build
node scripts/validate.mjs ./artifact
duya_cli plugin install-local ./artifact --trust
duya_cli agent list
```

Expected `agent list` output includes the Harness under `Registered harnesses:` (name is `agent.harnessName ?? agent.name`) and lists model profiles with `mounted`/`unmounted`. If no model profile is mounted, start the TUI and configure one with `/login` and `/model` first.

Start a session with your Harness:

```bash
duya_cli tui --harness <harness-name> --cwd /path/to/workspace
# or create a session and attach later:
duya_cli session new --harness <harness-name> --cwd /path/to/workspace
duya_cli session show <actor-id>
```

`--harness` requires a new TUI/run/session invocation; it cannot be combined with `--actor`. On session creation the CLI derives grants from `agent.requires` (see `references/architecture.md#grants-derived-for-a-session-cli`). `--permissions ask` (default) turns non-`/fs` declarations into approval-gated grants unless the manifest narrows/denies them; `--permissions auto-approve` grants them as allow. `/fs` defaults to allow. If your Harness does not need a resource, remove it from the manifest.

To make it the default when no `--harness` is passed, edit `<dataDir>/plugins.json` (default `~/.duya`, or `DUYA_DATA_DIR`):

```json
{ "defaultHarness": "<harness-name>" }
```

Only an active (not disabled) Harness applies. `--harness` always wins over the default.

Manage the local install:

```bash
duya_cli plugin disable <plugin-id>     # removes its templates from registration
duya_cli plugin enable <plugin-id>
duya_cli plugin uninstall <plugin-id>   # removes installed directory + trust approval
```

It is installed at `<dataDir>/plugins/local-harness-<sha256(plugin-id)>`; `plugins.json.trusted` contains `<plugin-id>@sha256-<artifact-integrity>`. On v0.1.0-preview.1, install records trust but does not clear disabled state or override an existing allowlist; run `duya_cli plugin enable <plugin-id>` separately if needed. Any edit to any artifact file changes the integrity, so always rebuild and re-run `install-local` (editing the installed directory directly makes it untrusted). The installed copy is standalone; the original project directory may be moved/deleted afterward.

For isolated CLI trials, set `DUYA_DATA_DIR` to a fresh directory. Sessions, plugins, and model configuration live in that data directory; switching directories hides previous sessions and installs. Do not combine with `DUYA_KERNEL_WS_URL` when managing local harnesses (`install-local` requires a local Kernel).

### Verification with the repository runner (development only)

If you are inside a duya checkout with a built Kernel (`npm run kernel:build`), skip installation and test the bundled entry directly:

```bash
npm run dev:harness -- --cmd node --arg <project>/artifact/harness.mjs --prompt "Hello"
```

It boots a temporary `duya-kerneld`, mounts a mock `/models/mock` provider, grants `/fs`, `/models/mock`, `/process`, registers the command as `dev-harness`, sends one message, and prints journal events until the actor parks or terminates. Good signs: `EFFECT_SETTLED` for the model call, your commit entry events, `CHECKPOINT_COMMITTED`, `ACTOR_PARKED` with reason `idle`, exit code 0. The mock returns `{ text }` (not `{ content }`) and legacy `{ token }` deltas, so use `stream: false` or tolerate that shape.

Outside the repository, install into an isolated data dir and run `duya_cli agent list`/a session; the first real test requires a configured model provider in that data dir.

## Desktop preview does not install external Harnesses

The released v0.1.0-preview.1 does not provide a Desktop local Harness install
action or a generic third-party Harness workbench. Built-in Coding can load
agent Skills from its supported local folders. This loads instructions, not the
generated executable Harness. Sharing a filesystem data directory with the CLI
does not enable the Desktop registration or session launch routes. Do not ask
users to search for a missing install button or approve a fake Desktop flow.

## Publishing/distribution reality

Marketplace package and connector support depends on the release and does not imply acceptance of arbitrary third-party executable Harness programs. Local installation of a Node Harness artifact is the supported path for external Harness authors. Publishing the source project to npm does not make Duya discover it; ship the artifact directory (or package it in your own installer) and have the user install it locally with trust. If you later need marketplace distribution, the artifact still must satisfy the same manifest/containment rules and the marketplace policy must explicitly allow Harness artifacts.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Harness "<name>" is not active` or `No agent harness registered` | Plugin not installed/enabled, trust rejected, or wrong name | `duya_cli agent list`; match `agent.harnessName`; `duya plugin enable <id>`; reinstall artifact if integrity changed |
| `install-local` fails: "Expected an executable Node Harness…" | Missing `agent`, wrong trustTier, `program` not `node`, or `args[0]` missing/escaping | Fix manifest/artifact; run `node scripts/validate.mjs ./artifact` |
| Install complains about entries/size/symlinks | `node_modules` or build output inside artifact | Install from `artifact/` with bundles only |
| `UNTRUSTED_IN_PROCESS` diagnostic / TUI lacks composer | `contributes.tui` present but artifact approval missing/stale | Review changed bytes, then reinstall with explicit `--trust`; check `plugins.json.trusted` |
| TUI: “No composer input contribution for protocol …” | `contributes.tui` entry absent, failed to load, or didn't call `registerComposerInput` for `agent.protocol.id` | Ensure bundled `tui.mjs` exports a valid TUI extension and registers the exact protocol id |
| `duya run` fails: “No agent client module for protocol …” | `duya run --print/--json` needs `agent.client` (`presentation` + `codec`) | Use `duya tui --harness`, or add a valid `agent.client` module |
| `CAPABILITY_DENIED` on `/models/...` or `/fs` | Resource not granted to session | Check active Host grants and mounted models, declare the minimum needed, and approve pending traps case by case |
| “No `/models/*` profile is granted” / no model available | No model configured/mounted in the data dir, or grant missing | Configure model via `/login` + `/model` in TUI; check `duya_cli agent list` shows a mounted profile; ensure `requires.models` includes `"*"` or the profile id |
| Every tool action returns `trap_pending` or waits | Grant policy is `ask` | Client must `/approve`/resolve the trap; or narrow manifest/resources; use `auto-approve` only with awareness |
| `TRAP_DENIED` | Approval denied, or approval burned/mismatched (args/hash changed) | Retry only with new approval; never mutate args under the same key |
| `EFFECT_UNKNOWN` after crash | Side-effecting invoke was in flight when the process died | On bootstrap reconcile via `resolveEffect` with evidence; do not mint a new key |
| `EFFECT_CONFLICT` | Same idempotency key with different request hash | Use deterministic keys from the exact request; a new logical action needs a new scope |
| `CHECKPOINT_CONFLICT` | Stale `expectedCheckpointSeq` (concurrent writer or bad cursor tracking) | One writer per actor; always use last reply `cp_seq`; re-bootstrap after conflict |
| Process exits immediately, journal shows crashes | Uncaught exception before first commit, or incorrect env access | Read stderr logs; do not write to stdout/socket; keep the process alive after `CANCEL` |
| Actor never parks; CPU/lease spin | Busy loop on `receive` timeout or missing `park()` | Park on empty receive / after each turn; exit when `parked: true` |
| TUI sends duplicate or lost messages after restart | Scalar/high-watermark acking | Ack exact consumed `seq` values; commit and park with the same ack set |
| TUI renders raw JSON or no messages | Entries not using `conversation.*` kinds, or traits not declared/registered | Use `conversation.user_msg`/`conversation.assistant_turn` and include `duya.conversation/v1` trait |
| External Harness appears in CLI but cannot run in Desktop preview | Desktop v0.1.0-preview.1 has no third-party Harness registration/launch flow | Use the separate CLI/TUI; do not widen permissions to compensate |
