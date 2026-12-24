# `duya-plugin.json` and plugin configuration

A Harness plugin manifest is a single JSON object parsed with strict schema validation. Unknown keys are stripped by the schema parser, so typos in optional sections fail silently unless you validate the artifact. Run `node scripts/validate.mjs <artifact>` or use the template's `npm run build`.

## Complete example

```json
{
  "schemaVersion": 1,
  "id": "local.myagent",
  "version": "0.1.0",
  "name": "My Agent",
  "description": "Concise domain assistant",
  "dependencies": [],
  "optionalDependencies": [
    {
      "pluginId": "builtin:duya-coding",
      "harnesses": ["duya-coding"],
      "reason": "Delegate code edits when installed"
    }
  ],
  "agent": {
    "name": "myagent",
    "harnessName": "myagent",
    "version": "0.1.0",
    "description": "Concise domain assistant",
    "trustTier": "in-process-trusted",
    "entrypoint": {
      "program": "node",
      "args": ["./harness.mjs"],
      "optionalArgs": { "mcpInstall": ["--enable-mcp-install"] }
    },
    "protocol": {
      "id": "local.myagent/v1",
      "traits": ["duya.conversation/v1"]
    },
    "requires": {
      "models": ["*"],
      "resources": [
        {
          "resource": "/fs",
          "actions": ["stat", "read", "readdir", "write"],
          "reason": "Read and edit workspace files",
          "policy": "allow"
        }
      ]
    }
  },
  "contracts": {
    "provides": [
      {
        "kind": "harness",
        "id": "duya.harness.worker/v1",
        "harnessName": "myagent",
        "priority": 50,
        "trustTier": "in-process-trusted"
      }
    ],
    "consumes": [
      {
        "slot": "reviewer",
        "capability": "duya.harness.review/v1",
        "kind": "harness",
        "optional": true,
        "preferredPlugins": ["builtin:duya-coding"],
        "authority": { "readOnlyWorkspace": true, "maxSpawnDepth": 2 }
      }
    ]
  },
  "contributes": {
    "tui": {
      "entry": "./tui.mjs",
      "trustTier": "in-process-trusted"
    },
    "workerHarnesses": [
      { "name": "myagent-worker", "entry": "./worker.mjs" }
    ],
    "agentCommands": [
      {
        "name": "mode",
        "description": "Switch this session's mode",
        "argument": "<fast|deep>",
        "required": true,
        "choices": [
          { "value": "fast", "description": "Short answers" },
          { "value": "deep", "description": "Longer reasoning" }
        ]
      }
    ]
  }
}
```

Omit sections you do not use. The template is the minimal valid version.

## Field reference

### Root

| Field | Rules and effect |
| --- | --- |
| `schemaVersion` | Must be the literal `1`. |
| `id` | Stable plugin identity (e.g. `local.myagent`, `builtin:duya-coding`). Used in `plugins.json` (`enabled`, `disabled`, `trusted`), diagnostics, and install directory hashing. Must be unique across discovered plugins; later sources override earlier ones with a `DUPLICATE_PLUGIN_ID` warning. |
| `version` | Semver string. Independent of `agent.version`. |
| `name` | Optional display label; Host falls back to `agent.name` or the id. Set it. |
| `description` | Optional display text. |
| `dependencies` | Required plugin dependencies. Missing → activation fails (`MISSING_DEPENDENCY`); cycles fail (`DEPENDENCY_CYCLE`). Entry shape `{ pluginId, harnesses?, reason? }`. The listed harness names (or the dependency's default harness name) become allowed spawn targets. |
| `optionalDependencies` | Same shape, but absence only degrades optional slots. Present deps still contribute allowed harness names. |
| `agent` | Required for a runnable Harness artifact. See below. |
| `contracts` | Versioned capability offers/requests. See below. |
| `contributes` | Host/UI surface contributions. See below. |
| `assets` | `{ "skillsDir": "./skills" }` declares packaged skills; Host mounts enabled skill directories read-only for sessions when supported. |
| `marketplace` | Publisher/listing metadata used by catalog packages; local Harness artifacts do not need it. |

### `agent`

| Field | Rules and effect |
| --- | --- |
| `name` | Required. Default harness template name if `harnessName` is absent. Also identifies the agent in UI/metadata. |
| `harnessName` | Registered Kernel harness name used by `--harness <name>`, `agent.requires` consumers, and dependency `harnesses` matching. Defaults to `agent.name` for CLI registration, but Desktop's plugin-to-workbench mapping reads `agent.harnessName` directly — always set it (the template sets both to the same value). |
| `version` | Required string; the Agent's own version. |
| `description` | Optional. |
| `trustTier` | `in-process-trusted` (standard for executable local Harnesses), `kernel-provider`, `sandbox-iframe`, `declarative`. Only `in-process-trusted` and `kernel-provider` can register spawnable templates; local install additionally requires one of these (or a provided harness contract with one). Use `in-process-trusted` for artifact installs. |
| `entrypoint.program` | Local install requires the literal `"node"`. The Host substitutes its own Node/runtime executable. |
| `entrypoint.args` | Non-empty string array. For local install, `args[0]` must be a relative path resolving to a regular file inside the artifact (e.g. `"./harness.mjs"`). Relative paths in later args are also resolved inside the plugin directory; an escaping/missing path causes registration to fail. Other args are passed through. |
| `entrypoint.optionalArgs` | Map of named argument groups (`"mcpInstall": ["--enable-mcp-install"]`) appended only when the Host enables that feature group. Unknown group names are ignored by hosts that don't use them. |
| `protocol.id` | Non-empty protocol identifier (e.g. `local.myagent/v1`). Stored in session metadata and used by clients/extensions to choose a projection/renderer. Keep it stable. |
| `protocol.traits` | Optional composable trait ids. Include `duya.conversation/v1` for conversation semantics, `duya.artifacts/v1` for artifacts, `duya.interaction/v1` for widgets/interactions. Traits are recorded in actor metadata and resolved by client registries. |
| `client` | Optional trusted in-process module (`entry`, `trustTier: "in-process-trusted"`) exporting `presentation` and `codec`. Required for host-side session projection and for `duya run --print/--json`; TUI and Desktop generic workbench work without it. |
| `assets.skillsDir` | Plugin-relative skills directory (same role as root `assets`). |
| `usesLocalSkills` | `true` opts the agent into Host-managed personal skill mounts where supported. |
| `requires.models` | Array of profile ids or `["*"]`. CLI turns this into `/models/<id>` or `/models/*` grants with actions `["*"]` and policy `allow`. |
| `requires.resources` | Array of `{ resource, actions, reason?, optional?, policy? }`. `resource` is an absolute resource path/prefix (e.g. `/fs`, `/process`, `/ext/mcp/*`, `/net`, `/actors`). `actions` must be non-empty. `spawn` is stripped from unscoped `/actors` declarations; declare worker/contract harnesses instead. `policy` may narrow to `ask` or `deny`; `allow` cannot widen Host policy. CLI defaults: `/fs` allow, others ask unless `--permissions auto-approve`. |

A manifest declaration is a request, not a grant. The Host decides actual grants at session creation; the Kernel enforces them at call time. Declare the minimum needed.

### `contracts`

- Capability ids use `<name>/v<major>` (e.g. `duya.harness.worker/v1`); major versions must match.
- `provides` item: `{ kind, id, harnessName?, resource?, actions?, priority?, trustTier? }`. For a spawnable Harness contract use `kind: "harness"`, `id`, `harnessName` (defaults to agent's harness name), optional `priority` (higher wins preferences), and a template-allowlisted `trustTier`. Non-harness providers use `kind: "resource"` or `"service"` with `resource` and `actions`.
- `consumes` item: `{ slot, capability, kind?, preferredPlugins?, optional?, authority? }`. `slot` is the name used by `kernel.actors.delegate(slot, ...)` or `contracts.invoke`. `optional` defaults to `false` (missing required provider blocks consumer activation). `preferredPlugins` biases selection. `authority` ceilings: `maxGrants` (resource requirement array), `readOnlyWorkspace`, `maxSpawnDepth` (positive int), `allowedActions` (for service contracts).
- Binding selection: provider with matching kind/version; preferences first; `slotBindings[consumerPluginId][slot]` overrides global `contractBindings[capability]`. Users can set both in `plugins.json`. Bindings are resolved at activation; change preferences and open a new session.
- The Kernel rechecks slot authority and attenuates mounts/grants at spawn; a manifest binding alone grants nothing.

### `contributes`

| Field | Effect |
| --- | --- |
| `tui` | `{ entry, trustTier? }` loaded by the CLI TUI for target `tui`. Must export a TUI extension (`default`, `extension`, or `createExtension()` returning `{ name, register(api) }`). `trustTier` must be `in-process-trusted` for code execution in the CLI process. This is where composer input for a custom protocol id lives. |
| `ui` | Desktop/Web UI module contribution: `{ entry, icon?, assets?, scopes?, targets?, trustTier?, settingsOnly? }`. Trusted in-process UI needs bundled browser build support; sandbox-iframe UI is isolated and receives only host-bridged scopes (`session:own`, `agent:run`, `workspace:read`). Do not depend on `contributes.ui` for a locally installed Harness; omit it and rely on the generic workbench. |
| `workerHarnesses` | Private child templates `{ name, entry: "./..." }` (max 32). Registered only when the plugin is active and its agent trust tier is template-allowlisted; names cannot collide with other active templates. Spawn rights still require contract authority/grants. |
| `agentCommands` | Slash commands surfaced by the host composer for the agent's protocol: `{ name, description, argument?, required?, choices?, aliases?, clientAction? }` max 32. `clientAction` must reference a Host-implemented action id; plugins cannot ship handlers. |
| `themes` | `{ id, label?, tokens }` declarative theme files. |
| `providers` | `{ resource, command, args }` kernel-provider contributions (trust tier `kernel-provider`); advanced/optional. |

## Artifact structural constraints (local install)

Enforced by `inspectHarnessInstallCandidate` / `inspectLocalHarnessArtifact`:

- `duya-plugin.json` at directory root; `agent` present.
- Agent has a template-allowlisted trust tier (`in-process-trusted`), `entrypoint.program === "node"`, and a contained, existing `entrypoint.args[0]`.
- Only regular files and directories; no symlinks, devices, or sockets.
- At most 4096 entries, nesting depth 32, total unpacked size 128 MiB.
- All contribution entries (`tui.entry`, `workerHarnesses[].entry`) must stay inside the artifact and exist.
- Integrity is the SHA-256 over every relative path + file contents. Editing any file changes approval, so reinstall after edits.

## User configuration files

`<dataDir>/plugins.json` (default dataDir `~/.duya`, override with `DUYA_DATA_DIR`):

```json
{
  "defaultHarness": "myagent",
  "disabled": ["some.plugin"],
  "enabled": [],
  "trusted": ["local.myagent@sha256-<integrity>"],
  "contractBindings": { "duya.harness.worker/v1": "builtin:duya-coding" },
  "slotBindings": { "local.myagent": { "reviewer": "builtin:duya-coding" } }
}
```

- `enabled`: when non-empty, only listed ids are active (except bundled? no—applies to all non-disabled plugins; prefer `disabled` for exceptions). Empty/absent means all non-disabled are active.
- `disabled`: ids never activated; also prevents template registration.
- `trusted`: local Harness artifact approvals (`<id>@sha256-...`, written by install-local) or workspace approvals (`<id>@<realPath>`). Workspace config `<cwd>/.duya/plugins.json` contributes preferences but its `trusted` field is ignored.
- `defaultHarness`: template name used when the user does not pass `--harness`; only effective if that Harness is active. CLI `--harness` overrides it.
- `bindings`: shell/theme/editor/markdown/image binding preferences; unrelated to Harness execution.

## Diagnostics worth recognizing

`INVALID_MANIFEST` (schema parse failed), `DUPLICATE_PLUGIN_ID`, `UNTRUSTED_IN_PROCESS` (extension skipped; trust missing), `INVALID_ENTRY_PATH` / `AGENT_CLIENT_ENTRY_UNRESOLVED` (missing or escaping file), `AGENT_CLIENT_INVALID_EXPORTS` (client module lacks `presentation`/`codec`), `WORKER_HARNESS_TRUST_REJECTED` / `WORKER_HARNESS_NAME_CONFLICT` / `WORKER_HARNESS_ENTRY_UNRESOLVED`, `MISSING_DEPENDENCY`, `DEPENDENCY_CYCLE`, `MISSING_HARNESS`. Fix the manifest/artifact; do not silence diagnostics by copying plugins into bundled directories.
