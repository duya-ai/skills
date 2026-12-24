# Harness SDK and durable loop

Install: `npm install @duya-ai/harness-sdk@0.1.0 @duya-ai/protocol@0.1.0` (Node 22+). Bundle both into the artifact; the runtime host does not provide `node_modules`.

## Published API surface (verify against `node_modules/@duya-ai/harness-sdk/index.d.ts`)

`connectHarness(overrides?) → Promise<HarnessConnection>` reads `DUYA_KERNEL_SOCKET`, `DUYA_ACTOR_ID`, `DUYA_LEASE_TOKEN`; it performs `hello` and starts heartbeats. Never print or forward those env values.

`HarnessConnection` (published 0.1.0):

| Member | Behavior |
| --- | --- |
| `actorId`, `epoch`, `connectionId`, `abortSignal`, `resetAbortSignal()` | Identity and cooperative-cancel signal (aborted on `CANCEL` or `KILL` push). Reset after handling `CANCEL`; do not reuse an aborted signal for the next turn. |
| `onSignal(listener) → unsubscribe` | Raw signal push frames (`CANCEL`, `PAUSE`, `RESUME`, `KILL`). Track `KILL` separately if you need to distinguish it from `CANCEL`. |
| `bootstrap()` | Returns `{ checkpoint, entries, unacked_count, unresolved_effects, pending_traps, mounts, workspace?, grants, budget, usage, contract_slots? }`. No host paths. |
| `listResources(prefix?)` | Returns granted `ResourceDescriptor[]` filtered by the prefix. |
| `receive({ timeoutMs })` | Earliest eligible control then normal message, or `null` on timeout. Stamps delivery epoch; redelivered next epoch if unacked. |
| `pollSteer({ limit })` | Non-blocking drain of `steer` messages. |
| `invoke(resource, action, args, options)` | Capability-checked call. Options: `idempotencyKey`, `sideEffect`, `budgetEstimate`, `stream`, `onTrap` (`"wait"` default or `"return_pending"`), `timeoutMs`, `signal`, `onStart(callId)`, `onDelta(data, chunkIndex)`. Resolves `{ effect_status, output?, usage?, trap_id?, call_id }`. |
| `commit(input)` | `{ expectedCheckpointSeq, controlState?, appendEntries?, headEntryId?, baseEntryId?, ackedSeqs?, events?, terminal?, terminalResult? }` → `{ cp_seq, journal_seq }`. |
| `park(input)` | Same as commit plus `wakeAtMs?`, `waitTraps?`, `reason?` → `{ parked, terminated?, cp_seq, next_messages? }`. `parked: true` means the process can exit; `parked: false` returns queued messages to process. |
| `resolveEffect({ idempotencyKey, resolution, evidence?, result?, actualUsage? })` | Reconciles an `UNKNOWN` effect. `resolution`: `"confirmed_settled"`, `"confirmed_not_executed"`, `"abandoned"`; `evidence` is required. |
| `emit({ topic, correlationId?, coalesce?, payload })` | Ephemeral push to watchers (UI slots `ui.widget` / `ui.status`, progress telemetry). Not persisted. |
| `actors` | `spawn`, `delegate(slot, input)`, `send`, `wait({ childActorIds, mode, correlationId, park })`, `list`, `entries`, `cancel`, `capabilities()`. |
| `contracts` | `list()`, `get(slot)`, `invoke(slot, action, args, options)` for bound resource/service contracts. |
| `exit({ expectedCheckpointSeq, reason })`, `close()` | Exit/close helpers; prefer clean `park()` for idle. |

Other exports: `createVirtualFsClient`, `createResourceDiscoveryClient`, `classifyError`, `retryProtocolOperation`, `createTrapBarrier`, `parkForTraps`, `filterGrantedTools`, `queryUnresolvedEffects`, `recoverEffect`. `recoverEffect` rejects missing evidence.

> Current repo source also adds `createTurnTracker`, `reconcileOnBootstrap`, `createDeterministicIdempotencyKey`, `isLeaseLostError`, `onLeaseLost`, and `leaseLost`, plus warm-pool connection support. Those are **not** in the published npm `0.1.0` package; check the installed `.d.ts`. The template implements the small equivalents locally so it builds against npm today.

## Canonical durable loop

```ts
import { createHash, randomUUID } from "node:crypto";
import { connectHarness } from "@duya-ai/harness-sdk";
import type { StateEntryDraft, JsonValue } from "@duya-ai/protocol";

const isLeaseLost = (e: unknown) =>
  (e as { code?: string })?.code === "STALE_EPOCH" || (e as { code?: string })?.code === "LEASE_EXPIRED";
const key = (resource: string, action: string, args: unknown, scope: string) =>
  `${scope}:${createHash("sha256").update(JSON.stringify({ resource, action, args })).digest("hex")}`;

const kernel = await connectHarness();
let killed = false;
kernel.onSignal(frame => { if (frame.signal === "KILL") killed = true; });

const boot = await kernel.bootstrap();
for (const effect of boot.unresolved_effects ?? []) {
  await kernel.resolveEffect({
    idempotencyKey: effect.idempotency_key,
    resolution: "abandoned",
    evidence: { reason: "startup_reconcile" },
  });
}

let cpSeq = boot.checkpoint?.cp_seq ?? 0;
let head = boot.checkpoint?.head_entry_id ?? null;
let state = boot.checkpoint?.control_state ?? { phase: "idle", turns: 0 };
let acks: number[] = [];

const commit = async (entries: StateEntryDraft[], nextHead: string, nextState: unknown) => {
  const r = await kernel.commit({
    expectedCheckpointSeq: cpSeq,
    controlState: nextState as JsonValue,
    appendEntries: entries,
    headEntryId: nextHead,
    ackedSeqs: acks,
  });
  acks = [];
  cpSeq = r.cp_seq;
  head = nextHead;
  state = nextState;
};

while (!killed) {
  const msg = await kernel.receive({ timeoutMs: 30_000 });
  if (!msg) {
    const parked = await kernel.park({
      expectedCheckpointSeq: cpSeq,
      controlState: state as JsonValue,
      headEntryId: head,
      ackedSeqs: acks,
      reason: "idle",
    });
    acks = [];
    if (parked.parked) break;
    continue;
  }

  acks.push(msg.seq); // exact consumed seqs only; never a high-watermark
  try {
    // Handle text / structured payload; call resources; build entries.
    const user: StateEntryDraft = {
      entry_id: `e_${randomUUID()}`,
      parent_id: head,
      kind: "conversation.user_msg",
      data: { kind: "conversation.user_msg", channelSeq: msg.seq, content: [{ type: "text", text: String((msg.payload as { text?: string })?.text ?? "") }] },
    };
    const reply = await kernel.invoke("/models/default", "complete", {
      system: "You are concise.",
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      maxTokens: 512,
    }, { idempotencyKey: key("/models/default", "complete", { seq: msg.seq }, kernel.actorId), sideEffect: false, signal: kernel.abortSignal });

    const text = (reply.output as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "";
    const assistant: StateEntryDraft = {
      entry_id: `e_${randomUUID()}`,
      parent_id: user.entry_id,
      kind: "conversation.assistant_turn",
      data: { kind: "conversation.assistant_turn", sourceCallId: reply.call_id, modelProfile: "default", content: [{ type: "text", text }], stopReason: "end_turn" },
    };
    await commit([user, assistant], assistant.entry_id, { ...(state as object), turns: ((state as { turns?: number }).turns ?? 0) + 1 });
  } catch (err) {
    if (killed || isLeaseLost(err)) break;
    if (kernel.abortSignal.aborted) kernel.resetAbortSignal(); // CANCEL: stay alive
    // Commit an error/cancel note, reset pending acks, then continue.
  }

  const parked = await kernel.park({
    expectedCheckpointSeq: cpSeq,
    controlState: state as JsonValue,
    headEntryId: head,
    ackedSeqs: acks,
    reason: "idle",
  });
  acks = [];
  if (parked.parked) break;
}
await kernel.close();
```

The shipped template (`assets/harness-template/src/harness.ts`) is the authoritative reference; this snippet omits error entry details for brevity.

## Rules that prevent corruption

- **Ack exact seqs**: `acked_seqs` holds only messages you consumed. A scalar/high-watermark ack drops interleaved normal/control/steer messages. If a consumed message is unacked, `park()` refuses (or stores an error) and the actor is restarted with duplication.
- **Serialize commits**: one `expectedCheckpointSeq` writer per actor. On `CHECKPOINT_CONFLICT`, re-bootstrap and reconcile; do not blindly overwrite. Multiple concurrent invokes in one loop are fine, but commit once per decision.
- **Control state is small**: keep pointers/flags/counters (recommended 1–4 KiB) in `control_state`; put messages, tool outputs, and history in `appendEntries`. The SDK elides unchanged `controlState` on the wire by hashing it.
- **Entry chain**: each entry's `parent_id` names the prior head; set `headEntryId` to the last appended entry. Append multiple entries in one commit (user message + assistant reply) so history never has a dangling half-turn.
- **Idle = park**: never spin on `receive` timeouts. Park after finishing a turn; wake on the next message, resolved trap, or timer.
- **Priming history**: `bootstrap().entries` contains entries from the base to head. Rebuild messages from durable entries, not from a private mutable list that assumes the process never restarts.
- **Side effects**: pass `idempotencyKey` for every mutation; `sideEffect: true` for writes/process runs/external effects. On crash while in flight, the effect becomes `UNKNOWN` and stays reserved until reconciled. `sideEffect: false` for model generation/read-like work allows retry under the same key after an interrupted attempt.
- **Retry discipline**: retry only transient failures with the same args and same key (or via `retryProtocolOperation(op, { idempotencyKey } | "read")`). A changed arg hash under the same key is `EFFECT_CONFLICT`; a settled key returns its cached result with no driver call.
- **Reconciliation**: on startup call `bootstrap()`; for each `unresolved_effects` entry choose `confirmed_settled` (attach evidence/actual usage), `confirmed_not_executed` (unlock retry with the same key), or `abandoned` (permanently fail the key). Never replay an `UNKNOWN` effect with a new key.
- **Cancellation**: on `CANCEL`, `kernel.abortSignal` aborts; in-flight `invoke` rejects with `CANCELLED` (or aborts). Commit a `cancelled` note, `resetAbortSignal()`, keep the process alive. `KILL` is terminal; don't catch it as cancel.
- **Lease loss**: `STALE_EPOCH` or `LEASE_EXPIRED` means another epoch owns the actor. Stop issuing syscalls immediately and exit 0; do not retry or commit.
- **Logs**: write to `stderr`, never the protocol socket or `stdout` (stdout is captured as logs by the host). Do not log tokens, secrets, raw credentials, or unnecessary prompt bodies.

## Resource catalog for agent authors

Discover what is granted before use: `await kernel.listResources(prefix)` and `bootstrap().grants`. An ungranted resource fails with `CAPABILITY_DENIED`; a policy `ask` grant may wait for approval or return `trap_pending`.

| Resource | Key actions | Notes |
| --- | --- | --- |
| `/fs` | `stat`, `read`, `readdir`, `write`, `mkdir`, `remove`, `rename` | Paths are virtual (`/workspace/...`) and resolved against configured mounts. Reads are fast-path; mutations need idempotency keys. `write` preconditions: `{ mode: "any" \| "must_not_exist" \| "if_match", etag? }`; use `createVirtualFsClient(kernel)` for typed wrappers (`readText`, `write`, `readdir`, `stat`). `etag` is `sha256:<hex>` for whole files; `stat` may return null above 16 MiB unless `compute_etag: true`. |
| `/process` | `run` | `{ program, args?, cwd, env?, stdin?, timeout_ms?, stream? }` → `{ exit_code, stdout, stderr, timed_out, duration_ms }`. `cwd` is virtual and validated against mounts. Env is cleared + allowlisted. Process execution is sandboxed per Kernel policy; inspect `kernel.health` from a client if you need `sandbox_mode`. |
| `/models/<profile>` | `complete` | Model completion provider. Request/response shapes and streaming in `references/model-and-traits.md`. |
| `/net` | `http` | HTTP restricted by grant constraints (`allowed_hosts`, `allowed_methods`), with SSRF protections; `secret://name` substitution only when configured and allowed. |
| `/secrets` | `list_refs` | Lists names/configured flags only; never read values. |
| `/ext/mcp/*` | tool-specific actions | MCP tools mounted by the Host; discover descriptors via `listResources("/ext/mcp/")`. |
| `/actors` | `spawn`, `list`, `send`, `wait`, `cancel`, `kill`, `read_entries`, `capabilities_self` | Child lifecycle. `spawn` requires template allowlist via contracts/workers; child mounts/grants/budgets are attenuated. |
| contract slots | slot-defined | `kernel.actors.delegate(slot, input)` for Harness slots; `kernel.contracts.invoke(slot, action, args)` for resource/service slots. |

## Traps (approval) semantics

When a grant policy is `ask`, the first phase of `invoke` creates `AwaitingTrap` plus an OPEN trap:

- `onTrap: "wait"` (default): `invoke()` waits while the process is alive; a connected client resolving the trap lets the host complete the transition and return the real result. Simple, but the process must remain running while waiting.
- `onTrap: "return_pending"`: `invoke()` resolves `{ effect_status: "trap_pending", trap_id }`. Persist enough metadata (resource, action, args, idempotency key, trap id) in control state, then `park()`. On wake, the client's resolution injects a control message `{ kind: "trap_resolved", trap_id, decision }` into the channel. On `approve`, re-invoke with the **same** `(args, idempotencyKey)`; the host burns the one-time approval and dispatches. On `deny`, record a denial (`TRAP_DENIED`) and move on. `waitTraps` on `park()` can make the park itself wait for trap settlement.

## Errors you must handle

| Error / code | Meaning | Required reaction |
| --- | --- | --- |
| `STALE_EPOCH`, `LEASE_EXPIRED` | Another incarnation owns the lease | Exit immediately; no further syscalls/commits |
| `CANCELLED` / aborted `abortSignal` | Cooperative cancel | Abort current work, reset signal, stay alive |
| `TRAP_DENIED` | User denied approval (or approval consumed/mismatched) | Record denial; do not retry without new approval |
| `CAPABILITY_DENIED` | Missing or insufficient grant/constraint | Tell the model/user; do not attempt bypasses |
| `EFFECT_UNKNOWN` | A prior side effect has unknown outcome | Reconcile via `resolveEffect` with evidence; do not use a new key |
| `EFFECT_CONFLICT` | Same key reused with different args/request hash | Use a new key only if it's genuinely a distinct operation |
| `CHECKPOINT_CONFLICT` | Stale `expectedCheckpointSeq` | Re-bootstrap; re-evaluate against latest checkpoint |
| `ACTOR_TERMINATED` | Actor is terminal | Stop; no further syscalls |
| `BUDGET_EXHAUSTED` | Actor/subtree budget exceeded | Stop work; report partial result/terminal state |
| `retryable: true` | Transient RPC/driver error | Retry with same key or `retryProtocolOperation` |
