# Duya Harness architecture

## Boundaries

| Layer | Owns | Must not own |
| --- | --- | --- |
| Rust Kernel (`duya-kerneld`) | Actors, durable checkpoints/entries, leases, channels, capability checks, budget accounting, effect ledger, traps, built-in resource drivers, mounted providers | Prompts, agent loops, model vendor protocols, MCP tool implementations |
| Host (CLI/TUI bootstrap, Desktop main, Web BFF) | Plugin discovery, trust, activation, harness registration, session grants, model provider mounts, client transport, native UI shell | Agent turn policy, conversation semantics, tool logic |
| Agent/Harness process (official or third-party) | Agent loop, prompt/context construction, model calls, tool selection/execution, history and compaction policy, presentation semantics | Bypassing grants, reading host paths, trusting client-supplied authority, registering itself as trusted |
| Client (TUI/Desktop/Web projection) | Rendering entries/journal/streams, approvals UI, sending user input | Running agent logic or widening capabilities |

Built-in agents (`agents/coding`, `agents/coordinator`, `agents/notebook`, `agents/dreaming`) use the same public Harness SDK and manifest format as a third-party Harness. The Kernel has no hidden agent API; anything they do must be expressible through granted resources and the public protocol.

## Runtime shape of a third-party Harness

```text
Host (duya CLI/TUI or Desktop)
  │ discovers duya-plugin.json, validates trust + entry paths
  │ registers Kernel template { name, program:"node", args:[...] }
  │ creates Actor with mounts, grants (from manifest + contracts), budget
  ▼
duya-kerneld
  │ leases Actor to a spawned Harness process
  │ injects DUYA_KERNEL_SOCKET, DUYA_ACTOR_ID, DUYA_LEASE_TOKEN
  ▼
Harness process (Node 22+, @duya-ai/harness-sdk)
  │ bootstrap → checkpoint + entries + grants + mounts + unresolved effects
  │ receive ChannelMessage → invoke resource → commit → park
  ▼
Resources: /fs, /process, /net, /models/<profile>, /ext/mcp/*, /actors, mounted providers
```

The Harness is an ordinary local process. It has no API keys, database paths, or host mount paths in its environment. Model credentials stay in the Host/user-space providers that mount `/models/<profile>`. Every syscall after `hello` is fenced by the actor lease; a stale process gets `STALE_EPOCH`/`LEASE_EXPIRED` and must exit, leaving the new lease owner to continue from the last committed checkpoint.

## Actor model essentials

- **Checkpoint**: the durable state cursor. `checkpoint.cp_seq` is the optimistic concurrency token for `commit()`/`park()`; `checkpoint.control_state` is small mutable state (pointers, flags, counters — keep to a few KiB); `head_entry_id` points at the newest appended entry.
- **Entries**: append-only immutable records (`entry_id`, `parent_id`, `kind`, `data`) that hold history, messages, tool results, compactions. Read them back from `bootstrap().entries`.
- **Channel messages**: user input, steers, and control messages (`trap_resolved`). Each has a unique `seq`; acknowledgement is exact (`acked_seqs: [seq]`), never a high-watermark. Unacked consumed messages block `park()`; unconsumed messages are redelivered on the next epoch.
- **Park**: atomically commits and releases the lease so the process can exit (`parked: true`) and be restarted on new input, trap resolution, or timer. Idle actors should hold no RAM.
- **Signals**: `CANCEL` asks for cooperative cancellation (abort in-flight calls, commit a cancelled note, stay alive, reset the abort signal); `KILL` terminates; `PAUSE` suppresses wakeup until `RESUME`.
- **Resources and grants**: every `invoke(resource, action, args)` passes the capability engine. A missing grant fails with `CAPABILITY_DENIED`; a grant with policy `ask` produces a trap (`AwaitingTrap`) until a client approves/denies. Argument constraints (path prefix, allowed programs, allowed harnesses, timeout/bytes caps) are enforced by the Kernel, not the Harness.
- **Effect ledger**: mutations with `side_effect: true` and an idempotency key run two-phase; a crash between dispatch and settlement becomes `UNKNOWN`, which must be reconciled (`resolveEffect`) with evidence, never retried blindly under a fresh key. Pure reads and explicitly non-mutating calls can skip the durable mutation path.

## Loading and discovery chain (current source)

Typical discovery order for the CLI distribution; this does not describe a packaged Desktop local installer:

1. Bundled plugins (`<cliRoot>/bundled-plugins`, or `DUYA_BUNDLED_PLUGINS_DIR`), already trusted.
2. User plugins under `<dataDir>/plugins/` (one directory per plugin; `@scope/name` nested layouts also recognized).
3. Workspace plugins under `<cwd>/.duya/plugins/`.

Configuration merge:

- `<dataDir>/plugins.json` owns user preferences and trust approvals (`enabled`, `disabled`, `trusted`, `defaultHarness`, `contractBindings`, `slotBindings`, `bindings`, `activeShell`).
- `<cwd>/.duya/plugins.json` can override preferences for that workspace, except `trusted` is ignored there: workspace code needs explicit user-level approval (`<id>@<realPath>`) or `duya plugin install-local`.
- `duya plugin install-local` copies the artifact to `<dataDir>/plugins/local-harness-<sha256(id)>`, writes `<id>@sha256-<artifact integrity>` into `trusted`, removes the id from `disabled`, and registers/unregisters templates in a running local Kernel when reachable.

Active plugins form a `ClientActivationPlan` for the target client (`tui`, `desktop`, `web`) and a contract binding plan (dependency sorting, required/optional contracts, slot resolution). A Harness template becomes runnable only when its plugin is active, its `agent.trustTier` is `in-process-trusted` or `kernel-provider` (for template registration), and the entrypoint resolves inside the plugin directory.

## Grants derived for a session (CLI)

`buildAgentSessionGrants(manifest, plan)` in the Host turns `agent.requires` into Kernel grants:

- `requires.models: ["*"]` → `/models/*` with actions `["*"]`, policy `allow`.
- `requires.models: ["id"]` → `/models/id` with actions `["*"]`, policy `allow`.
- Each `requires.resources` entry → its declared actions (actor `spawn` is stripped from unscoped `/actors` declarations). Policy: manifest `deny` wins; manifest `ask` becomes the Host's approval-gated policy; otherwise the Host's per-resource/default policy applies. CLI defaults: `/fs` is `allow`; other resources are `ask` under `--permissions ask` and `allow` under `auto-approve`.
- Contract slots add `/actors:spawn` (scoped to allowed harness templates), plus supervision grants (`/actors:list`, `/actors/*: send,wait,cancel,kill,read_entries`) when a spawn grant exists.
- The manifest cannot force `allow` against Host policy; it can only request/narrow. The user or Host remains the authority.

Published Desktop v0.1.0-preview.1 does not expose the generic third-party Harness installation and launch flow. Use the standalone CLI/TUI flow above. A CLI grant policy does not carry over to a different Host.

## Durable storage expectations

Kernel data lives under `<dataDir>` (`DUYA_DATA_DIR`, default `~/.duya`): `kernel.db` (SQLite WAL), `archive/`, `kernel.sock`, plus Host configuration such as `plugins/` and `plugins.json`. The Harness never touches these files directly; it reads/writes only through resources (`/fs` virtual paths such as `/workspace/...`) and Kernel syscalls. Workspace files are exposed through `MountSpec` virtual paths; `host_path` is deliberately hidden from `bootstrap()`.

## Where authority is enforced

- Registration/template allowlists: Host/Kernel (`allowed_harnesses` derived from deps/contracts and private workers).
- Argument-level authority and budget: Kernel capability engine, grant constraints, budget manager.
- Process isolation: Kernel sandbox policy for `/process` (Linux bwrap, macOS Seatbelt; best-effort/disabled where configured) and optional harness isolation; runtime truth is `kernel.health` (`sandbox_mode`, `sandbox_backend`), not assumptions.
- Conversation policy, refusing unsafe prompts, tool choice, and user-facing transparency: the Harness.
