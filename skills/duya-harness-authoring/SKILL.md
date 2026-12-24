---
name: duya-harness-authoring
description: Author, package, install, and debug standalone Duya Kernel Harnesses (Agent plugins) outside the duya repository with the public @duya-ai SDKs. Use when asked to create a new custom Duya Agent/Harness (such as a coding agent, coordinator, or domain assistant), scaffold a my-agent project, wire the durable actor loop and model/tool capabilities, add TUI support, validate a Harness artifact, or load it into a standalone Duya CLI.
license: MIT
metadata:
  agent_created: "true"
---

# Duya Harness Authoring

Build a Harness as an external Node.js project, bundle it into a self-contained artifact directory, and install that artifact through a supported standalone CLI/TUI release. Never copy Agent code into the duya repository; depend only on published packages (`@duya-ai/harness-sdk`, `@duya-ai/protocol`) and bundle them into the artifact.

## Published preview boundary

Duya Desktop v0.1.0-preview.1 Coding can read this Skill from a local skills folder,
but Desktop cannot import or launch an arbitrary self-authored Harness artifact.
Download the separate supported macOS/Linux CLI archive and verify its checksum; a
Desktop command named duya may open the GUI. The Windows preview cannot run the
Kernel. See the [release-specific CLI instructions](references/packaging-and-verification.md)
and use a fresh test profile. A separate profile is not a sandbox; approve trusted
Node code explicitly and use a separate VM/container for stronger host isolation.

## What a Harness is

- **Kernel (`duya-kerneld`)** owns actors, durable checkpoints/entries, leases, capability grants, the effect ledger, budgets, and resource drivers (`/fs`, `/process`, `/models/*`, `/ext/*`).
- **Harness process** owns one Actor: its loop, prompts, conversation/tool policy, when to call a model or resource, and what to commit. It connects through 3 injected env vars (`DUYA_KERNEL_SOCKET`, `DUYA_ACTOR_ID`, `DUYA_LEASE_TOKEN`) and speaks the Kernel protocol via `connectHarness()`.
- **Plugin manifest (`duya-plugin.json`)** tells the Host the Harness name, Node entrypoint, protocol id, traits, requested capabilities (`agent.requires`), and optional TUI contribution. The Host discovers it, checks trust, registers a Kernel harness template, derives session grants from the manifest, and starts sessions.
- **Artifact directory** is the installable unit: `duya-plugin.json` plus bundled `.mjs` files. Local installs reject symlinks, non-Node entrypoints, entries outside the directory, >4096 entries, and >128 MiB. `node_modules` must not be inside it; bundle instead.

Load references only when needed: `references/architecture.md`, `references/manifest.md`, `references/harness-sdk.md`, `references/model-and-traits.md`, `references/packaging-and-verification.md`, `references/patterns.md`.

## Workflow

### 1. Scaffold the project

For a new Harness, run the bundled generator (Node 22+, writes only plain text files). `<skill-dir>` is the directory containing this `SKILL.md`:

```bash
node "<skill-dir>/scripts/scaffold.mjs" <target-dir> \
  --name "<Display Name>" --id "local.<plugin-id>" --harness "<harness-name>" \
  --description "<one line>"
```

The script resolves its template from its own location, so it does not depend on the current working directory. If you copied the skill into your agent’s skills directory, use the copied folder as `<skill-dir>`. In a cloned repository, use `skills/duya-harness-authoring` within the clone.

Defaults derive from the target directory (e.g. `my-agent` → id `local.myagent`, kebab-case harness name `my-agent`, protocol `<id>/v1`). The generated project has `src/harness.ts` (durable loop), `src/tui.ts` (TUI composer encoding), `duya-plugin.json`, and `scripts/{build,validate}.mjs`. Ask the user for the agent's purpose and required capabilities before editing; if a Harness project already exists, read its manifest and entry files before changing anything.

### 2. Decide the contract before coding

- Choose a stable `id`, `harnessName`, and protocol id `<id>/v1`; changing them later breaks sessions and plugin preferences.
- Declare only capabilities the Harness calls: `agent.requires.models` (`["*"]` or profile ids) and `agent.requires.resources` (resource path + actions). See `references/manifest.md` for grant policy rules.
- Add `protocol.traits` `["duya.conversation/v1"]` when the agent has user/assistant turns; this makes the TUI render entries generically. Custom traits are allowed, but then the TUI needs a protocol extension.
- Keep the durable loop and state layout in mind before adding features; see `references/harness-sdk.md`.

### 3. Implement the actor loop

Follow the template in `references/harness-sdk.md`:

1. `connectHarness()`; track `KILL` via `onSignal`; stop on `STALE_EPOCH` / `LEASE_EXPIRED`.
2. `bootstrap()`; reconcile every `unresolved_effects` entry with `resolveEffect` instead of replaying blindly; rebuild state from `checkpoint`, `entries`, and `control_state`.
3. Loop on `receive({ timeoutMs })`; `ack` every consumed message's exact `seq`; handle `{kind:"user_msg"|"steer", content}` and optionally compatible `{text, prompt}` messages from another client (not a Desktop installation claim).
4. Call only granted resources with `idempotencyKey`; use `sideEffect: true` for external mutations and `false` for model generation.
5. Commit `controlState`, appended entries, `headEntryId`, and exact `ackedSeqs` atomically; then `park()` to release CPU/RAM. Exit cleanly when `parked: true`.
6. On cooperative `CANCEL`, abort the current call, `resetAbortSignal()`, commit a `common.system_note` with `reason:"cancelled"`, and stay alive. Never treat `CANCEL` as a crash.

Run `npm install`, `npm run typecheck`, `npm run build`. The build bundles entries with esbuild into `artifact/` and runs validation automatically. For repository-local iteration only, smoke-test without installing:

```bash
npm run dev:harness -- --cmd node --arg <project>/artifact/harness.mjs --prompt "Hello"
```

(The repo mock provider returns `{text}` instead of `{content:[...]}`; the template tolerates both. Outside the repo, test by installing into an isolated `DUYA_DATA_DIR` or the user's data dir.)

### 4. Validate and install

```bash
npm run build                       # writes artifact/ and validates it
node scripts/validate.mjs ./artifact
# Use the duya_cli shell function in the release-specific reference, not the Desktop launcher.
# Run the trusted-code step only after reviewing the artifact and receiving user approval.
duya_cli plugin install-local ./artifact --trust
duya_cli plugin enable <plugin-id>   # only if disabled or excluded by an allowlist
duya_cli agent list                  # expect the harness name under Registered harnesses
duya_cli tui --harness <harness-name> --cwd /path/to/scratch-workspace
```

Install is local-only and requires `--trust`. The CLI copies the artifact into `<dataDir>/plugins/local-harness-<sha256(id)>` and records `<id>@sha256-...` in `<dataDir>/plugins.json`. `duya plugin disable <id>`, `enable <id>`, and `uninstall <id>` manage it. `DUYA_DATA_DIR` (default `~/.duya`) isolates tests; a separate client or a different data dir won't see the install.

The above is a standalone CLI/TUI workflow. Desktop preview does not provide a local Harness installer or generic third-party Harness workbench. Do not infer registration, launch, or granted resources in Desktop just because the CLI installs the artifact into a data directory that Desktop can read.

### 5. Extend with tools, approvals, or child agents

- Tools and approval traps: see `references/patterns.md#tools-and-approvals`.
- Worker/child Harnesses and cross-Harness contracts (`actors.delegate`, `contracts.provides/consumes`): see `references/patterns.md#child-agents-and-contracts`.
- Supporting `duya run --print/--json`: requires an `agent.client` module exporting `presentation` and `codec`; the template intentionally omits it. TUI does not need it. Details in `references/model-and-traits.md#host-projections-and-runnable-modes`.

## Pitfalls to check every time

- **Published SDK surface**: npm `@duya-ai/harness-sdk@0.1.0` does not export the newer safety helpers (`createTurnTracker`, `reconcileOnBootstrap`, `createDeterministicIdempotencyKey`, `isLeaseLostError`) nor `onLeaseLost`/`leaseLost`. Check `node_modules/@duya-ai/harness-sdk/index.d.ts`; the template implements equivalent local checks. Don't import symbols that only exist in the duya repo worktree.
- **Artifact self-containment**: install from `artifact/`, never the project root; bundling must include the SDK. A missing import or a `node_modules` copy causes install failure or size-limit rejection.
- **Ack and park discipline**: ack exact consumed seqs (not a high-watermark); an unacked consumed message makes `park()` refuse; never busy-loop when `receive` times out—park instead.
- **Traps/auth failures**: a grant with policy `ask` turns a mutating call into `trap_pending` or waits for client approval; a denied trap surfaces `TRAP_DENIED`, not a generic provider error.
- **No composer input in TUI**: a custom protocol id without a `contributes.tui` extension registering `registerComposerInput` makes `duya tui --harness` refuse to send. The template registers one.
- **CANCEL vs KILL vs lease loss**: abort and continue on `CANCEL`; exit on `KILL` or `STALE_EPOCH`/`LEASE_EXPIRED`; never `process.exit()` on cooperative cancel.
- **Effect safety**: retrying with a new idempotency key after an unknown outcome can duplicate side effects; resolve the existing effect first. Different args with the same key fail `EFFECT_CONFLICT`.
- **Workspace trust**: `<cwd>/.duya/plugins` is discoverable, but workspace `plugins.json` cannot grant execution trust; use user-level `plugins.json` or `install-local`.

## Reference map

| File | Read it for |
| --- | --- |
| `references/architecture.md` | Boundaries, discovery/loading chain, actor lifecycle, authority model |
| `references/manifest.md` | Every `duya-plugin.json` field, trust rules, grants derivation, config files |
| `references/harness-sdk.md` | Published SDK API, loop rules, commit/park, resources, errors, recovery |
| `references/model-and-traits.md` | Model `complete` contract, conversation/interaction traits, TUI/Desktop integration |
| `references/packaging-and-verification.md` | Artifact rules, install commands, run modes, diagnostics, troubleshooting |
| `references/patterns.md` | Tools/approvals, child agents/contracts, host integrations, durable history |
