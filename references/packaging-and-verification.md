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

```bash
npm run typecheck
npm run build
node scripts/validate.mjs ./artifact
duya plugin install-local ./artifact --trust
duya agent list
```

Expected `agent list` output includes the Harness under `Registered harnesses:` (name is `agent.harnessName ?? agent.name`) and lists model profiles with `mounted`/`unmounted`. If no model profile is mounted, start the TUI and configure one with `/login` and `/model` first.

Start a session with your Harness:

```bash
duya tui --harness <harness-name> --cwd /path/to/workspace
# or create a session and attach later:
duya session new --harness <harness-name> --cwd /path/to/workspace
duya session show <actor-id>
```

`--harness` requires a new TUI/run/session invocation; it cannot be combined with `--actor`. On session creation the CLI derives grants from `agent.requires` (see `references/architecture.md#grants-derived-for-a-session-cli`). `--permissions ask` (default) turns non-`/fs` declarations into approval-gated grants unless the manifest narrows/denies them; `--permissions auto-approve` grants them as allow. `/fs` defaults to allow. If your Harness does not need a resource, remove it from the manifest.

To make it the default when no `--harness` is passed, edit `<dataDir>/plugins.json` (default `~/.duya`, or `DUYA_DATA_DIR`):

```json
{ "defaultHarness": "<harness-name>" }
```

Only an active (not disabled) Harness applies. `--harness` always wins over the default.

Manage the local install:

```bash
duya plugin disable <plugin-id>     # removes its templates from registration
duya plugin enable <plugin-id>
duya plugin uninstall <plugin-id>   # removes installed directory + trust approval
```

It is installed at `<dataDir>/plugins/local-harness-<sha256(plugin-id)>`; `plugins.json.trusted` contains `<plugin-id>@sha256-<artifact-integrity>`. Install also removes the id from `disabled` and, when `plugins.json` has a non-empty `enabled` allowlist, appends the id to it. Any edit to any artifact file changes the integrity, so always rebuild and re-run `install-local` (editing the installed directory directly makes it untrusted). The installed copy is standalone; the original project directory may be moved/deleted afterward.

For isolated trials, set `DUYA_DATA_DIR` (or `DUYA_DATA_ROOT` for Desktop) to a fresh directory. Sessions, plugins, and model configuration live in that data directory; switching directories hides previous sessions and installs. Do not combine with `DUYA_KERNEL_WS_URL` when managing local harnesses (`install-local` requires a local Kernel).

### Verification with the repository runner (development only)

If you are inside a duya checkout with a built Kernel (`npm run kernel:build`), skip installation and test the bundled entry directly:

```bash
npm run dev:harness -- --cmd node --arg <project>/artifact/harness.mjs --prompt "Hello"
```

It boots a temporary `duya-kerneld`, mounts a mock `/models/mock` provider, grants `/fs`, `/models/mock`, `/process`, registers the command as `dev-harness`, sends one message, and prints journal events until the actor parks or terminates. Good signs: `EFFECT_SETTLED` for the model call, your commit entry events, `CHECKPOINT_COMMITTED`, `ACTOR_PARKED` with reason `idle`, exit code 0. The mock returns `{ text }` (not `{ content }`) and legacy `{ token }` deltas, so use `stream: false` or tolerate that shape.

Outside the repository, install into an isolated data dir and run `duya agent list`/a session; the first real test requires a configured model provider in that data dir.

## Install into Duya Desktop

1. Open **Settings → Plugins → Agent Harness** (or the Plugins hub).
2. Choose the local Harness install action and select the **artifact directory** (not the project root).
3. Inspect the shown manifest details (plugin id, Harness name, protocol, requested models/resources) and confirm trust.
4. Open the Harness from the workbench switcher. Without a bundled UI contribution it opens the generic Harness workbench: new session, optional workspace picker, message composer, cancel, and Approve/Deny buttons for pending traps.

Desktop stores local installs under its local Kernel data directory using the same `@duya/plugin` local-harness manager as the CLI; uninstall is available from the plugin details. Two current limitations matter for third-party Harnesses:

- The generic workbench creates sessions with `grants: []`, so a Harness that needs `/models/*` or `/fs` cannot get them there. If the user needs model access, use `duya tui --harness ...` against the same Kernel (or a client that creates sessions with proper grants). Do not claim Desktop grants declared capabilities; it currently does not.
- Sessions are listed by `harnessName` and matched to the plugin; changing `agent.harnessName` or plugin id after creating sessions separates them from the new install.

## Publishing/distribution reality

Marketplace v2 currently installs skill packs, sandboxed UI views, and inert connectors — not third-party executable Agent programs. Local installation of a Node Harness artifact is the supported path for external Harness authors. Publishing the source project to npm does not make Duya discover it; ship the artifact directory (or package it in your own installer) and have the user install it locally with trust. If you later need marketplace distribution, the artifact still must satisfy the same manifest/containment rules and the marketplace policy must explicitly allow Harness artifacts.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Harness "<name>" is not active` or `No agent harness registered` | Plugin not installed/enabled, trust rejected, or wrong name | `duya agent list`; match `agent.harnessName`; `duya plugin enable <id>`; reinstall artifact if integrity changed |
| `install-local` fails: "Expected an executable Node Harness…" | Missing `agent`, wrong trustTier, `program` not `node`, or `args[0]` missing/escaping | Fix manifest/artifact; run `node scripts/validate.mjs ./artifact` |
| Install complains about entries/size/symlinks | `node_modules` or build output inside artifact | Install from `artifact/` with bundles only |
| `UNTRUSTED_IN_PROCESS` diagnostic / TUI lacks composer | `contributes.tui` present but artifact approval missing/stale | Reinstall with `--trust` or approve in Desktop; check `plugins.json.trusted` |
| TUI: “No composer input contribution for protocol …” | `contributes.tui` entry absent, failed to load, or didn't call `registerComposerInput` for `agent.protocol.id` | Ensure bundled `tui.mjs` exports a valid TUI extension and registers the exact protocol id |
| `duya run` fails: “No agent client module for protocol …” | `duya run --print/--json` needs `agent.client` (`presentation` + `codec`) | Use `duya tui --harness`, or add a valid `agent.client` module |
| `CAPABILITY_DENIED` on `/models/...` or `/fs` | Resource not granted to session | Declare `requires.models`/`requires.resources`; in Desktop generic workbench grants are empty → use CLI/TUI; in TUI approve pending traps or `--permissions auto-approve` |
| “No `/models/*` profile is granted” / no model available | No model configured/mounted in the data dir, or grant missing | Configure model via `/login` + `/model` in TUI; check `duya agent list` shows a mounted profile; ensure `requires.models` includes `"*"` or the profile id |
| Every tool action returns `trap_pending` or waits | Grant policy is `ask` | Client must `/approve`/resolve the trap; or narrow manifest/resources; use `auto-approve` only with awareness |
| `TRAP_DENIED` | Approval denied, or approval burned/mismatched (args/hash changed) | Retry only with new approval; never mutate args under the same key |
| `EFFECT_UNKNOWN` after crash | Side-effecting invoke was in flight when the process died | On bootstrap reconcile via `resolveEffect` with evidence; do not mint a new key |
| `EFFECT_CONFLICT` | Same idempotency key with different request hash | Use deterministic keys from the exact request; a new logical action needs a new scope |
| `CHECKPOINT_CONFLICT` | Stale `expectedCheckpointSeq` (concurrent writer or bad cursor tracking) | One writer per actor; always use last reply `cp_seq`; re-bootstrap after conflict |
| Process exits immediately, journal shows crashes | Uncaught exception before first commit, or incorrect env access | Read stderr logs; do not write to stdout/socket; keep the process alive after `CANCEL` |
| Actor never parks; CPU/lease spin | Busy loop on `receive` timeout or missing `park()` | Park on empty receive / after each turn; exit when `parked: true` |
| TUI sends duplicate or lost messages after restart | Scalar/high-watermark acking | Ack exact consumed `seq` values; commit and park with the same ack set |
| TUI renders raw JSON or no messages | Entries not using `conversation.*` kinds, or traits not declared/registered | Use `conversation.user_msg`/`conversation.assistant_turn` and include `duya.conversation/v1` trait |
| Desktop generic workbench shows no response, TUI works | Desktop payload shape `{text, prompt}` not handled, or grants empty for `/models` | Parse both payload shapes; use CLI/TUI for model access (current Desktop grants `[]`) |
