# Patterns: tools, approvals, child agents, durable history

## Tools and approvals

Define tools on the model request:

```ts
const tools = [
  {
    name: "read_file",
    description: "Read a UTF-8 workspace file",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "/workspace/relative/path" } },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "Create or replace a workspace file",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, text: { type: "string" } },
      required: ["path", "text"],
    },
  },
];
```

When `reply.output.stopReason === "tool_use"` (or `content` has `tool_use` blocks), execute each block and feed a `tool_result` block back on the next model call:

```ts
// model turn: append assistant content (including tool_use blocks) to history
// then for each block where block.type === "tool_use":
const result = await executeTool(block); // returns { ok, text } or persists an awaiting-trap state
// append to the same user-role tool result message:
history.push({
  role: "user",
  content: [
    { type: "tool_result", toolUseId: block.id, ok: result.ok, content: result.text },
  ],
});
```

Tool implementations map one-to-one onto granted resources:

```ts
async function readFile(path: string) {
  const r = await kernel.invoke("/fs", "read", { path, max_bytes: 262_144, encoding: "utf8" }, {
    idempotencyKey: key("/fs", "read", { path, seq }, scope),
    sideEffect: false,
    signal: kernel.abortSignal,
  });
  return (r.output as { data: string }).data;
}

async function writeFile(path: string, data: string, scope: string) {
  const args = { path, data, precondition: { mode: "any" }, create_parents: true };
  const r = await kernel.invoke("/fs", "write", args, {
    idempotencyKey: key("/fs", "write", args, scope),
    sideEffect: true, // mutation: durable effect ledger + budget + possible trap
    signal: kernel.abortSignal,
  });
  return r.output; // { etag, bytes_written }
}

async function runProcess(program: string, args: string[], cwd: string, scope: string) {
  const request = { program, args, cwd, timeout_ms: 30_000 };
  const r = await kernel.invoke("/process", "run", request, {
    idempotencyKey: key("/process", "run", request, scope),
    sideEffect: true,
    signal: kernel.abortSignal,
  });
  return r.output as { exit_code: number | null; stdout: string; stderr: string; timed_out: boolean; duration_ms: number };
}
```

Each tool's idempotency scope should include the turn/step identity (`${actorId}:${turnId}:${toolCallId}`), not only the args, so the same tool call in a later turn is a distinct logical operation while a crash retry of the same step reuses the same key.

### Approvals

Approval is a **grant policy**, not a tool flag. If `/fs` or `/process` is granted with policy `ask` (explicitly in the manifest or by Host default for non-`/fs` resources), the Kernel raises a trap on the mutation:

- **Default (`onTrap: "wait"`)**: `await kernel.invoke(..., { sideEffect: true, idempotencyKey })` suspends until a client approves/denies. On approve the call completes; on deny it throws `TRAP_DENIED`. This is enough for a process that stays alive while waiting. The TUI exposes `/approve` and `/deny`; Desktop generic workbench shows Approve/Deny buttons for pending traps.
- **Durable (`onTrap: "return_pending"`)**: `invoke` resolves `{ effect_status: "trap_pending", trap_id }`. Do not retry or create a new trap. Persist enough state to resume:

```ts
// controlState
pendingTrap: {
  trapId, resource: "/fs", action: "write", args, idempotencyKey,
  toolCallId: block.id, toolName: "write_file",
}

// then park the actor (trap resolution wakes it with a control message)
await kernel.park({ expectedCheckpointSeq: cpSeq, controlState: state, headEntryId: head, ackedSeqs: acks, reason: "awaiting_trap" });

// on wake, message.payload may be:
// { kind: "trap_resolved", trap_id, decision: "approve" | "deny" }
if (decision === "approve") {
  const res = await kernel.invoke(resource, action, args, {
    idempotencyKey,
    sideEffect: true,
    signal: kernel.abortSignal,
  });
  // append tool_result with res.output
} else {
  // append tool_result { ok: false, content: "TRAP_DENIED" } and clear pendingTrap
}
```

The approved re-invoke must use the **same** `(resource, action, args, idempotencyKey)`; the Kernel verifies the request hash, burns the one-time approval, and dispatches once. Never fabricate a new key or modified args for the retry. If the user denies, continue the conversation with a failed `tool_result`; don't crash the actor. `park({ waitTraps })` is available when the actor should park until specific traps resolve.

## Child agents and contracts

Spawn rights are granted only through contracts or private workers; a manifest `requires.resources` entry cannot grant unscoped `spawn`. The pattern has three parts:

**Provider plugin** (e.g. a code worker):

```json
{
  "contracts": {
    "provides": [
      { "kind": "harness", "id": "acme.harness.worker/v1", "harnessName": "acme-worker", "priority": 100, "trustTier": "in-process-trusted" }
    ]
  },
  "contributes": {
    "workerHarnesses": [{ "name": "acme-worker", "entry": "./worker.mjs" }]
  }
}
```

**Consumer plugin** (e.g. a coordinator):

```json
{
  "contracts": {
    "consumes": [
      {
        "slot": "worker",
        "capability": "acme.harness.worker/v1",
        "kind": "harness",
        "optional": true,
        "preferredPlugins": ["acme.coordinator-worker"],
        "authority": { "readOnlyWorkspace": false, "maxSpawnDepth": 2 }
      }
    ]
  }
}
```

**Runtime delegation** (consumer):

```ts
const boot = await kernel.bootstrap();
if (!kernel.contracts.list().worker) {
  // optional slot unavailable: degrade; do not spawn by arbitrary template name
}

const child = await kernel.actors.delegate("worker", {
  initialMessage: {
    kind: "acme.task",
    taskId,
    brief,
    // Both provider and consumer must agree on this message/receipt payload shape.
  },
  // Optional: readOnlyWorkspace: true, budgetRatioBps: 5000, metadata: {...}
  idempotencyKey: `delegate:${taskId}`,
});

// Either suspend for the child or keep working, then wait atomically:
const waited = await kernel.actors.wait({
  childActorIds: [child.child_actor_id],
  mode: "all", // or "any"
  correlationId: `wait:${taskId}`,
  park: {
    expectedCheckpointSeq: cpSeq,
    controlState: state,
    headEntryId: head,
    ackedSeqs: acks,
  },
});
// waited.status is "ready" | "parked" | "interrupted"; if parked, return from the lease
// and reissue the same wait/correlationId after wake. Terminal results are in waited.results.
```

- `delegate` returns `{ child_actor_id, journal_seq, slot, harness_template, capability }`. By default it derives attenuated child mounts from the parent's mounts (read-only when `readOnlyWorkspace` or the slot ceiling requires), intersects parent grants with the slot's `maxGrants` ceiling, and adds a receipt grant `/actors/<parent_actor_id>:send` (unless `includeReceiptGrant: false`).
- The child reports results by sending a channel message to its parent actor (or through the agreed contract task/receipt entries). The parent reads it as a normal channel message.
- Cancel with `kernel.actors.cancel({ childActorId, force?: false })` (cooperative) or `force: true`; list children via `kernel.actors.list()`, direct entries via `kernel.actors.entries(...)`.
- Workers are private: they are not interactive harnesses, can't be selected via `--harness`, and cannot collide with an existing template name. Both provider and consumer must be active; required dependencies block activation, `optionalDependencies` only remove delegation.
- Cross-Harness contracts do not standardize task/receipt payloads. Define your own versioned schema inside the capability ID (increment major version for breaking changes) and handle mismatches explicitly.

## Durable conversation history and compaction

- Store messages as entries (`conversation.user_msg`, `conversation.assistant_turn`, `conversation.tool_result`) and rebuild history from `bootstrap().entries` on every lease. Do not rely on an in-memory transcript surviving a restart.
- Keep `controlState` to pointers/flags: `headEntryId` (also stored in checkpoint), `compactedBeforeEntryId`, `turnCount`, active turn id, pending trap, selected model profile. Keep the latest checkpoint small; the Kernel persists it every commit.
- For long sessions, compact when estimated input approaches the model window:
  1. Select an old prefix of entries (keep recent turns and any open tool_use/tool_result pairs intact).
  2. Ask the model for a summary with a bounded prompt.
  3. Append a `conversation.compaction` entry `{ kind, summary, compactedUpToEntryId }` and record a pointer in controlState (do not delete entries; they remain the audit log).
  4. Rebuild request messages from the summary plus entries after `compactedUpToEntryId`.
- Keep the system prompt as a stable prefix and mark cache-friendly parts if the provider supports prompt caching; avoid rewriting early messages every turn.
- Check `bootstrap.budget` and inspects `usage` fields on replies to avoid exhausting `max_steps`/token budgets mid-turn. The Kernel persists `BUDGET_EXHAUSTED` and kills the actor when a limit is reached.

## Streaming and presentation extras

- Streaming: pass `stream: true` and accumulate `onDelta`; the Kernel sends delta pushes for the call to journal watchers, and final assistant entries with the same `sourceCallId` let clients replace the in-flight stream cleanly.
- Session commands: describe slash commands in `contributes.agentCommands` and implement behavior through a TUI extension `registerSessionCapability` (read state from projection / run an action by sending a channel payload). `clientAction` references a Host-implemented action id; plugins cannot register host action handlers.
- TUI extension can register renderers for custom entry kinds/tools, `registerComposerInput` for mentions/encodings, and `registerInteractionHandler` for custom `uiKind` responses. Use these only when the generic conversation rendering is insufficient; they run trusted in-process in the CLI, so keep them small and side-effect free.
