/**
 * __DISPLAY_NAME__ — a minimal Duya Kernel Harness.
 *
 * Owns one durable actor: receives channel messages, calls `/models/<profile>`
 * through the Kernel capability gateway, commits conversation entries, and
 * parks. All state that must survive a crash is committed; nothing else is
 * assumed to outlive the lease.
 *
 * Written against the published `@duya-ai/harness-sdk@0.1.0` surface only, so it
 * builds with no access to the duya repository.
 */
import { createHash, randomUUID } from "node:crypto";
import { connectHarness, type HarnessConnection, type ParkInput } from "@duya-ai/harness-sdk";
import type { JsonValue, StateEntryDraft, StateEntryRecord } from "@duya-ai/protocol";
import { AGENT_NAME, PROTOCOL_ID, TRAITS } from "./constants.js";

type Role = "user" | "assistant";

interface ContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

interface ModelMessage {
  role: Role;
  content: ContentBlock[];
}

interface AgentState {
  protocol: string;
  traits: string[];
  schemaVersion: 1;
  phase: "idle" | "running";
  modelProfile: string | null;
  turnCount: number;
}

interface ModelReply {
  content: ContentBlock[];
  stopReason: string;
  modelProfile: string;
  callId: string;
}

const SYSTEM_PROMPT = `You are ${AGENT_NAME}, an agent running inside Duya. Answer directly and concisely.`;

function parseArgs(argv: string[]): { model: string | null } {
  let model: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model") model = argv[++i] ?? null;
  }
  return { model };
}

/** STALE_EPOCH / LEASE_EXPIRED mean another process owns the actor: stop immediately. */
function isLeaseLost(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "STALE_EPOCH" || code === "LEASE_EXPIRED";
}

/** Stable key per (model, request, turn) so a crash-retry reuses the same effect. */
function deterministicKey(resource: string, action: string, args: unknown, scope: string): string {
  const digest = createHash("sha256").update(JSON.stringify({ resource, action, args })).digest("hex");
  return `${scope}:${digest}`;
}

function initialState(saved: unknown): AgentState {
  const record = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  return {
    protocol: PROTOCOL_ID,
    traits: [...TRAITS],
    schemaVersion: 1,
    phase: "idle",
    modelProfile: typeof record.modelProfile === "string" ? record.modelProfile : null,
    turnCount: typeof record.turnCount === "number" && Number.isFinite(record.turnCount) ? record.turnCount : 0,
  };
}

function historyFromEntries(entries: readonly StateEntryRecord[]): ModelMessage[] {
  const history: ModelMessage[] = [];
  for (const entry of entries) {
    const data = entry.data as Record<string, unknown> | null;
    if (!data || !Array.isArray(data.content)) continue;
    if (entry.kind === "conversation.user_msg") {
      history.push({ role: "user", content: data.content as ContentBlock[] });
    } else if (entry.kind === "conversation.assistant_turn") {
      history.push({ role: "assistant", content: data.content as ContentBlock[] });
    }
  }
  return history;
}

/**
 * Accepts our `duya.conversation/v1` payloads and the `{ text, prompt }` shape
 * possibly sent by another compatible client; this is not Desktop installation support.
 */
function parseIncoming(payload: unknown): { content: ContentBlock[]; isSteer: boolean } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (record.kind === "user_msg" || record.kind === "steer") {
    const content = Array.isArray(record.content) ? (record.content as ContentBlock[]) : [];
    return content.length > 0 ? { content, isSteer: record.kind === "steer" } : null;
  }
  const text = typeof record.text === "string" ? record.text : typeof record.prompt === "string" ? record.prompt : null;
  return text !== null && text.length > 0
    ? { content: [{ type: "text", text }], isSteer: false }
    : null;
}

async function resolveModelResource(
  kernel: HarnessConnection,
  requested: string | null,
  remembered: string | null,
): Promise<string | null> {
  let available: string[];
  try {
    available = (await kernel.listResources("/models/")).map(resource => resource.resource);
  } catch {
    return null;
  }
  const explicit = requested ?? remembered ?? process.env.DUYA_HARNESS_MODEL ?? null;
  if (explicit) {
    const resource = explicit.startsWith("/models/") ? explicit : `/models/${explicit}`;
    if (available.includes(resource)) return resource;
  }
  if (available.includes("/models/default")) return "/models/default";
  return available[0] ?? null;
}

function normalizeReply(output: unknown): { content: ContentBlock[]; stopReason: string } {
  const record = output && typeof output === "object" ? (output as Record<string, unknown>) : {};
  const blocks = Array.isArray(record.content)
    ? (record.content as ContentBlock[]).filter(block => block && typeof block === "object" && typeof block.type === "string")
    : [];
  if (blocks.length > 0) {
    return { content: blocks, stopReason: typeof record.stopReason === "string" ? record.stopReason : "end_turn" };
  }
  // Older mock providers (including `dev:harness`) return `{ text }` only.
  const text = typeof record.text === "string" ? record.text : "";
  return { content: [{ type: "text", text }], stopReason: "end_turn" };
}

function entry(entryId: string, parentId: string | null, kind: string, data: Record<string, unknown>): StateEntryDraft {
  return { entry_id: entryId, parent_id: parentId, kind, data: data as JsonValue };
}

interface Session {
  kernel: HarnessConnection;
  cpSeq: number;
  headEntryId: string | null;
  history: ModelMessage[];
  state: AgentState;
}

async function commitTurn(
  session: Session,
  input: {
    appendEntries: StateEntryDraft[];
    ackedSeqs: number[];
    headEntryId: string | null;
    events?: Array<{ event_type: string; payload: JsonValue }>;
  },
): Promise<void> {
  const reply = await session.kernel.commit({
    expectedCheckpointSeq: session.cpSeq,
    controlState: session.state as unknown as JsonValue,
    appendEntries: input.appendEntries,
    headEntryId: input.headEntryId,
    ackedSeqs: input.ackedSeqs,
    ...(input.events ? { events: input.events } : {}),
  });
  session.cpSeq = reply.cp_seq;
  session.headEntryId = input.headEntryId;
}

async function parkIdle(session: Session): Promise<boolean> {
  const input: ParkInput = {
    expectedCheckpointSeq: session.cpSeq,
    controlState: session.state as unknown as JsonValue,
    headEntryId: session.headEntryId,
    ackedSeqs: [],
    reason: "idle",
  };
  const parked = await session.kernel.park(input);
  if (parked.parked) session.cpSeq = parked.cp_seq;
  return parked.parked;
}

async function invokeModel(
  session: Session,
  modelResource: string,
  request: { system: string; messages: ModelMessage[]; maxTokens: number },
  scope: string,
): Promise<ModelReply> {
  // `sideEffect: false` lets a crash mid-call retry under the same deterministic
  // key instead of becoming an unreconcilable UNKNOWN mutation. The model call
  // has no external state to protect; duplicate generation is acceptable here.
  const idempotencyKey = deterministicKey(modelResource, "complete", request, scope);
  const reply = await session.kernel.invoke(
    modelResource,
    "complete",
    request as unknown as JsonValue,
    { idempotencyKey, sideEffect: false, stream: false, signal: session.kernel.abortSignal },
  );
  const normalized = normalizeReply(reply.output);
  return {
    content: normalized.content,
    stopReason: normalized.stopReason,
    modelProfile: modelResource.slice("/models/".length),
    callId: reply.call_id,
  };
}

async function run(kernel: HarnessConnection, cli: { model: string | null }): Promise<void> {
  let killed = false;
  kernel.onSignal(frame => {
    if (frame.signal === "KILL") killed = true;
  });

  const bootstrap = await kernel.bootstrap();

  // Resolve unresolved effects before accepting work. This starter never sets
  // `sideEffect: true`, so effects reaching here come from future tool code and
  // are closed explicitly instead of being replayed blindly.
  for (const effect of bootstrap.unresolved_effects ?? []) {
    await kernel.resolveEffect({
      idempotencyKey: effect.idempotency_key,
      resolution: "abandoned",
      evidence: { reason: "startup_reconcile" },
    });
  }

  const session: Session = {
    kernel,
    cpSeq: bootstrap.checkpoint?.cp_seq ?? 0,
    headEntryId: bootstrap.checkpoint?.head_entry_id ?? null,
    history: historyFromEntries(bootstrap.entries ?? []),
    state: initialState(bootstrap.checkpoint?.control_state),
  };
  const modelResource = await resolveModelResource(kernel, cli.model, session.state.modelProfile);
  session.state.modelProfile = modelResource ? modelResource.slice("/models/".length) : null;

  while (!killed) {
    const message = await kernel.receive({ timeoutMs: 30_000 });
    if (!message) {
      if (await parkIdle(session)) break;
      continue;
    }

    const incoming = parseIncoming(message.payload);
    if (!incoming) {
      // Control or unknown payload: acknowledge so park() can succeed later.
      await commitTurn(session, {
        appendEntries: [],
        ackedSeqs: [message.seq],
        headEntryId: session.headEntryId,
      });
      if (await parkIdle(session)) break;
      continue;
    }

    const userEntryId = `e_${randomUUID()}`;
    const userEntry = entry(userEntryId, session.headEntryId, "conversation.user_msg", {
      kind: "conversation.user_msg",
      channelSeq: message.seq,
      content: incoming.content,
      turnId: `t_${message.seq}`,
      ...(incoming.isSteer ? { isSteer: true } : {}),
    });
    session.history.push({ role: "user", content: incoming.content });

    let assistant: ModelReply;
    try {
      if (!modelResource) {
        throw Object.assign(new Error("no_model"), { code: "NO_MODEL" });
      }
      assistant = await invokeModel(
        session,
        modelResource,
        { system: SYSTEM_PROMPT, messages: session.history, maxTokens: 1024 },
        `${kernel.actorId}:${message.seq}`,
      );
    } catch (err) {
      if (killed || isLeaseLost(err)) return;

      const cancelled = kernel.abortSignal.aborted || (err as { code?: string }).code === "CANCELLED";
      if (cancelled) kernel.resetAbortSignal();

      const reason = cancelled ? "cancelled" : "error";
      const messageText = cancelled
        ? "Turn cancelled."
        : (err as { code?: string }).code === "NO_MODEL"
          ? "No `/models/*` profile is granted to this session. Configure a model in Duya and grant `agent.requires.models`."
          : err instanceof Error ? err.message : String(err);
      const noteId = `e_${randomUUID()}`;
      const noteEntry = entry(noteId, userEntryId, "common.system_note", {
        kind: "common.system_note",
        reason,
        detail: { message: messageText },
      });
      session.state.turnCount += 1;
      await commitTurn(session, {
        appendEntries: [userEntry, noteEntry],
        ackedSeqs: [message.seq],
        headEntryId: noteId,
      });
      if (await parkIdle(session)) break;
      continue;
    }

    const assistantEntryId = `e_${randomUUID()}`;
    const assistantEntry = entry(assistantEntryId, userEntryId, "conversation.assistant_turn", {
      kind: "conversation.assistant_turn",
      sourceCallId: assistant.callId,
      modelProfile: assistant.modelProfile,
      turnId: `t_${message.seq}`,
      content: assistant.content,
      stopReason: assistant.stopReason,
    });
    session.history.push({ role: "assistant", content: assistant.content });
    session.state.turnCount += 1;

    await commitTurn(session, {
      appendEntries: [userEntry, assistantEntry],
      ackedSeqs: [message.seq],
      headEntryId: assistantEntryId,
      events: [{ event_type: "agent.turn_completed", payload: { turnId: `t_${message.seq}` } }],
    });
    if (await parkIdle(session)) break;
  }
}

const cli = parseArgs(process.argv.slice(2));
const kernel = await connectHarness();
try {
  await run(kernel, cli);
} catch (err) {
  if (!isLeaseLost(err) && !kernel.abortSignal.aborted) {
    process.stderr.write(`${AGENT_NAME} fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
} finally {
  await kernel.close().catch(() => {});
}
