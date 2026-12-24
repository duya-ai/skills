# Models, conversation traits, and client integration

## Calling a model

Models are mounted as `/models/<profileId>` resources by the Host/user-space providers (credentials stay in the Host). A Harness only needs a grant (`agent.requires.models`), discovery, and the `complete` action:

```ts
const modelProfileId = "default"; // or chosen from listResources("/models/")
const resource = `/models/${modelProfileId}`;
const reply = await kernel.invoke(resource, "complete", {
  system: "You are a concise assistant.",
  messages: [
    { role: "user", content: [{ type: "text", text: "Hello" }] },
  ],
  tools: [
    // optional; omitted if unused
  ],
  maxTokens: 1024,
  temperature: 0.7,
  toolChoice: "auto",
  parallelToolCalls: true,
  reasoningEffort: "medium",
  providerOptions: { /* provider-specific pass-through */ },
}, {
  idempotencyKey: key(resource, "complete", request, `${kernel.actorId}:${msg.seq}`),
  sideEffect: false,
  stream: false,
  signal: kernel.abortSignal,
});
const output = reply.output as ModelCompleteResponse;
```

`system` may be a string or `{ text, cacheHint? }[]` parts. `messages` must be `{ role: "user" | "assistant", content: ContentBlock[] }[]` where blocks support `text`, `image`, `thinking`, `tool_use`, `tool_result`, `blob_ref`, `opaque`. Preserve provider `opaque`/`thinking` blocks when replaying to the same provider; do not fabricate tool results. Validate input shapes locally; malformed requests fail as `invalid_request`.

Response (`reply.output`):

```json
{
  "content": [
    { "type": "thinking", "text": "..." },
    { "type": "text", "text": "Final answer" },
    { "type": "tool_use", "id": "call_1", "name": "read_file", "input": { "path": "a.txt" } }
  ],
  "stopReason": "tool_use",
  "usage": {
    "inputTokens": 120,
    "outputTokens": 40,
    "cacheReadTokens": 0,
    "costMicrosUsd": 35
  },
  "model": "provider-model-id",
  "responseId": "..."
}
```

`stopReason`: `end_turn`, `tool_use`, or `max_tokens`. Budget usage is also reported to the Kernel; `reply.usage` may be present for accounting. Some legacy/mock providers (for example `dev:harness`) return `{ text }` only; the template tolerates both.

**Profile choice**: enumerate `await kernel.listResources("/models/")` (only granted resources appear) rather than hardcoding. Prefer an explicit `--model` arg or saved profile, then `/models/default`, then the first granted model. Persist the chosen profile in `controlState` if switching is undesirable; never assume an ungranted profile exists.

**Streaming**: pass `stream: true` and `onDelta(data, chunkIndex)` to collect `ModelStreamDelta` objects (`text_delta`, `thinking_delta`, `tool_call_delta`, `signature_delta`). The Kernel also emits delta pushes for the call (`call_id`) to journal watchers, so the TUI can render in-flight text; commit the final assistant entry with `sourceCallId: reply.call_id` so clients tie the stream to the durable entry. If you only need the final answer, use `stream: false` (simplest, as in the template).

**Idempotency**: use a deterministic key scoped to the actor + consumed message seq. Model calls are retryable reads (`sideEffect: false`); a crash mid-call retries under the same key instead of leaving an `UNKNOWN` effect. External tool mutations must instead use `sideEffect: true` and reconciliation.

## `duya.conversation/v1` entry contract

Declare `"duya.conversation/v1"` in `agent.protocol.traits` (and register it from the TUI extension if you rely on trait resolution). The built-in TUI renders these entry kinds without a custom renderer:

| Entry `kind` | Required `data` fields | Notes |
| --- | --- | --- |
| `conversation.user_msg` | `kind`, `channelSeq`, `content: ContentBlock[]`; optional `turnId`, `isSteer`, `mentions`, `expectedTurnId`, `delegationTaskId` | `channelSeq` is the channel message `seq`; `isSteer: true` for steer messages. |
| `conversation.assistant_turn` | `kind`, `sourceCallId`, `modelProfile`, `content: ContentBlock[]`, `stopReason: "end_turn" \| "tool_use" \| "max_tokens" \| "cancelled"`; optional `turnId`, `usage`, `modelRequestId`, `forkCheckpoint`, `codingContext` | `sourceCallId` correlates the durable reply with the streamed/Push(Delta) call; `stopReason` must be one of the accepted strings (TUI shows it in parentheses). |
| `conversation.tool_result` | `kind`, `toolCallId`, `toolName`, `ok`, `output`; optional `sourceCallId`, `error`, `offloadedPath`, `mcpTarget` | Rendered via tool-result formatter; `ok: false` shows failure. |
| `conversation.compaction` | `kind`, `summary`, `compactedUpToEntryId` | Records a context compaction boundary. |
| `common.system_note` | `kind`, `reason` (`"cancelled" \| "unknown_effect" \| "trap_denied" \| "error" \| "config_changed" \| "stale_steer"`), `detail` | Rendered as a system note (warning/muted). |

Channel payloads accepted by the generic conversation flow:

- Normal user turn: `{ kind: "user_msg", content: ContentBlock[], mentions? }`
- Steer during a running turn: `{ kind: "steer", content: ContentBlock[], mentions?, expectedTurnId? }`
- Trap resolution wakeup (when using `onTrap: "return_pending"`): `{ kind: "trap_resolved", trap_id, decision: "approve" | "deny" }`

Recommended `controlState` for conversation harnesses: `{ protocol, traits, schemaVersion: 1, phase: "idle" | "running" | "awaiting_trap" | "awaiting_input", modelProfile, turnCount, pendingTrap: null | { trapId, resource, action, args, idempotencyKey } }`. Keep it small; store conversation history in entries.

## TUI integration

The TUI session shell chooses rendering by protocol and traits:

- A session whose protocol/traits include `duya.conversation/v1` uses the built-in session shell and trait renderers (user/assistant/tool/compaction/system/commands).
- Any other protocol needs a TUI protocol extension registered by `contributes.tui` (protocol-specific view).
- **Typed composer input is always required for a new protocol id**: the controller calls `resolveComposerInput(session.protocol)`. If nothing registers an encoder for `local.myagent/v1`, sending fails with “No composer input contribution for protocol …”. Your `contributes.tui` module must call `api.registerComposerInput({ protocol, sources, encode })`.

Minimal TUI extension (`src/tui.ts`, bundled to `./tui.mjs`):

```ts
export default {
  name: "myagent.tui",
  order: 50,
  register(api: any) {
    api.registerProtocolTraits?.("local.myagent/v1", ["duya.conversation/v1"]);
    api.registerComposerInput?.({
      protocol: "local.myagent/v1",
      sources: () => [],
      encode: ({ text }: { text: string }, { steer, expectedTurnId }: { steer: boolean; expectedTurnId?: string }) =>
        steer
          ? { kind: "steer", content: [{ type: "text", text }], ...(expectedTurnId ? { expectedTurnId } : {}) }
          : { kind: "user_msg", content: [{ type: "text", text }] },
    });
  },
};
```

Other TUI APIs available from `api` (all optional): `registerRenderer` (entry/tool/widget/interaction renderers), `registerSessionCapability` (drive session state such as model profile/effort and expose slash commands), `registerInteractionHandler`, `registerHostAuthorizedInteraction` (host keeps authorization and performs the effect), `registerCommand`, `registerKeybinding`, `registerTheme`, `registerMarkdownRenderer`, `registerCodeFenceRenderer`, `registerImageRenderer`, `registerLinkHandler`. Without a custom `agent.client` presentation, the TUI uses the host's raw projection: `activity` is undefined, so the controller always sends normal messages rather than steers and cannot show `/model` state. That is acceptable for simple conversation agents; add host-side presentation/session capabilities for richer behavior.

TUI launch: `duya tui --harness <harnessName> --cwd <workspace>` creates a fresh session using the manifest protocol/traits and derived grants. The TUI loads the plugin's `contributes.tui` module only if the plugin is active, trusted, and its entry is inside the plugin directory.

## Desktop / Web integration

- If a plugin has no UI view (the usual case for an npm-installed or local third-party Harness), Desktop/Web opens `GenericHarnessWorkbench` for it. It lists sessions whose `harnessName` matches, and creates new sessions with `harnessSpec: { type: "template", name: harnessName }`, `protocol`, an optional chosen workspace environment, and **`grants: []`**.
- Messages from the generic compositor are sent as `{ text: prompt, prompt }`. Your `parseIncoming` must accept this shape in addition to `{kind:"user_msg", content}`. The template does.
- Generic rendering (`projectGenericEntries`): role is inferred from `data.role` (`user|human`, `assistant|agent|model`, `system`) or from the entry `kind` (`conversation.user_msg` → user; `conversation.assistant_turn` → assistant; `common.system_note` → system; otherwise event). Text is extracted from `text | content | message | reply | output | echo` up to depth 2; arrays join `.text` / `.content` values. Use `conversation.*` entries or a simple `{ role, text }` entry to render cleanly.
- Pending traps for the active session are shown with **Approve / Deny** buttons calling `session.approveTrap(trap_id)` / `denyTrap(trap_id)`. Cancel and session creation are available; there is no generic `/model` picker or steer UI.
- Because grants are empty in the current generic workbench, model calls fail with `CAPABILITY_DENIED` (or the template reports no model profile) there. To exercise model/filesystem capabilities, use the CLI/TUI path or a bundled UI contribution with host-approved session creation. State this plainly when a user asks why Desktop cannot reach the model.
- `contributes.ui` supports trusted in-process UI (bundled browser build required) and sandbox-iframe views (isolated, limited host bridge methods `session.create/list/get/entries`, `agent.run/cancel`, `workspace.list/read`; session grants still come only from host approval). A locally installed artifact should not rely on a trusted in-process UI module.

## `duya.interaction/v1` (optional)

Emit ephemeral UI slots from the Harness with `kernel.emit({ topic, payload, coalesce? })`:

- `topic: "ui.widget"`, payload `{ key, placement?: "aboveEditor" | "belowEditor", content: string[] | JsonValue | null }` (`content: null` removes the widget).
- `topic: "ui.status"`, payload `{ key, text: string | null }` (`null` removes the status).
- `topic: "ui.notify"`, payload `{ message, level?: "info" | "warning" | "error" }`.

Persistent interactions use entry kind `interaction.requested` with `{ kind, id, uiKind, toolCallId, toolName, payload, assistantEntryId?, background? }`; the client answers with channel payload `{ kind: "interaction_response", id, value, cancelled? }` (the Coding agent's custom TUI extension handles its own `uiKind`). This is a shared trait, so the host projection tracks `widgetsByKey` / `statusesByKey` without importing your agent. For simple approvals, prefer ordinary grant traps over custom interactions.

## Host projections and runnable modes

| Surface | Needs `agent.client`? | Sends payload | Capability grants |
| --- | --- | --- | --- |
| `duya tui --harness` | No (raw fallback works; `contributes.tui` supplies composer input) | Your extension's `encode()` output | Host-derived from manifest |
| `duya session new --harness` + external client | No (client protocol decides) | You/client send `{kind:"user_msg", content}` | Host-derived |
| `duya run --prompt --harness` / `--json` | **Yes** — CLI lookup uses `dist.agentClients.get(protocol)` and fails without a codec | `codec.encodeInput(text)` | Host-derived |
| Desktop/Web generic workbench | No | `{ text, prompt }` | Empty array in current source |

An `agent.client` module (`agent.client.entry`, trusted) must export `presentation` (a `SessionPresentation` with `initialize`/`reduce` over `ProjectionAction` → `SessionProjection`) and `codec` (`{ encodeInput, turnCompletion, submittedTurn }`). The host loads it via the integrity-checked trusted module loader and keys it by `agent.protocol.id`; it must not be imported by the Harness process. Reusing the host projection reducer requires the internal `@duya/client` package (not published); a codec-only projection is nontrivial, so only add `agent.client` when `duya run` support is actually required. For an existing internal agent, copy the pattern from `agents/coding/src/presentation/client.ts`.
