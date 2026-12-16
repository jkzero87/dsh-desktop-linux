/**
 * dsh-auto-continue: when a turn ends because it hit the output limit (`max-tokens`), queue one continuation with
 * `agent.followup(...)` so the task goes on in a new turn without the user typing.
 *
 * - Hook: the logged `session/event` `turn/end` whose reason is `max-tokens`. The core's sticky max-tokens rule
 *   closes the turn anyway (`packages/core/agent-loop/src/agent.ts` keeps the turn outcome max-tokens once any
 *   step hit the ceiling), so an in-turn steer would spend a step on a turn that is closing; `agent.followup(...)`
 *   opens a real new turn, as the schedule plugin does (`packages/schedule/schedule/src/runtime.ts`).
 * - Trigger: only `turn/end` events whose reason is `max-tokens`. A completed turn, an aborted turn and an error
 *   reset the count instead.
 * - Deferred queueing: `agent.followup(...)` appends the message to the session, and the session rejects a
 *   reentrant append while the `turn/end` event is being published, so the follow-up is scheduled with
 *   `setImmediate` and runs after that append is published. Before queueing it re-checks that the session was
 *   not disposed, that no real user message arrived after the `turn/end`, and that the agent still resolves;
 *   a skipped or failed queueing is logged, never silent.
 * - Cap: `maxContinuations` consecutive continuations; the count resets on a `turn/end` whose reason is not
 *   `max-tokens` and on a `user/message` with source kind `user`. At the cap the turn closes and waits for the user.
 * - User takeover: when a real user message arrives while the plugin's follow-up is still queued in the agent
 *   inbox, the queued follow-up is removed from `agent.inbox.nextTurn`, so only the user's message runs.
 * - Children: sessions with `header.parentSession` (subagents and other delegated sessions) are left alone.
 * - The continuation is a `user/message` with source `{kind: "auto-continue", form: "notice"}`, so it is logged and
 *   rendered as an injected notice, not as a user prompt.
 * - Trace: one line per decision appended to `traceFile` (default `logs/auto-continue.log` under the DeepSeek
 *   Harness home), as dsh-cite-sources does.
 * @module dsh-auto-continue
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SOURCE_KIND, createPolicy } from "./policy.js";

const name = "auto-continue";
const inject = ["agents"];

export const DEFAULT_MESSAGE =
  "Your previous turn stopped at the output token limit. Do not restate or re-plan: "
  + "continue the same task from where it stopped and make the next tool call directly.";
const DEFAULT_TRACE_FILE = "logs/auto-continue.log";

/**
 * Validate the row config; misconfiguration fails at load.
 * @param {object | undefined} config - the row config.
 * @returns {{maxContinuations: number, message: string, traceFile: string}} the resolved config.
 */
export function resolveConfig(config) {
  const maxContinuations = config?.maxContinuations ?? 3;
  if (!Number.isInteger(maxContinuations) || maxContinuations < 1) {
    throw new TypeError("auto-continue: config.maxContinuations must be a positive integer");
  }
  const message = config?.message ?? DEFAULT_MESSAGE;
  if (typeof message !== "string" || message.trim() === "") {
    throw new TypeError("auto-continue: config.message must be a non-empty string");
  }
  const traceFile = config?.traceFile ?? DEFAULT_TRACE_FILE;
  if (typeof traceFile !== "string" || traceFile.length === 0) {
    throw new TypeError("auto-continue: config.traceFile must be a non-empty path");
  }
  return { maxContinuations, message, traceFile };
}

/**
 * Build one identified, frozen continuation message (the fields `createUserMessage` produces).
 * @param {string} text - the continuation text.
 * @param {number} continuation - the 1-based continuation number, shown in the notice summary.
 * @param {number} maxContinuations - the cap, shown in the notice summary.
 * @returns {object} the user message.
 */
export function continuationMessage(text, continuation, maxContinuations) {
  return Object.freeze({
    role: "user",
    content: Object.freeze([Object.freeze({ type: "text", text })]),
    source: Object.freeze({
      kind: SOURCE_KIND,
      form: "notice",
      summary: `Output limit reached: automatic continuation ${continuation}/${maxContinuations}`,
    }),
    id: randomUUID(),
  });
}

/** Logger plus append-only trace file; a failing file write is reported once through the logger. */
function createTrace(ctx, traceFile) {
  let file = traceFile;
  if (!path.isAbsolute(file)) {
    if (typeof ctx.dshHomePath !== "function") {
      throw new TypeError("auto-continue: config.traceFile is relative but the host provides no dshHomePath");
    }
    file = ctx.dshHomePath(file);
  }
  let writeFailed = false;
  return {
    file,
    write(level, message) {
      ctx.logger[level](message);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${new Date().toISOString()} ${level.toUpperCase()} ${message}\n`);
      } catch (error) {
        if (!writeFailed) ctx.logger.warn(`[auto-continue] cannot write trace file ${file}: ${error.message}`);
        writeFailed = true;
      }
    },
  };
}

function apply(ctx, config) {
  const options = resolveConfig(config);
  const policy = createPolicy(options);
  const trace = createTrace(ctx, options.traceFile);
  trace.write("info", `[auto-continue] loaded maxContinuations=${options.maxContinuations} trace=${trace.file}`);
  /** Sessions disposed since load; the deferred follow-up re-checks them before queueing. */
  const disposedSessions = new WeakSet();
  /** Real (`user`) messages logged per session, so a deferred follow-up can tell whether one arrived after its `turn/end`. */
  const userMessageCounts = new Map();

  ctx.on("session/event", (session, event) => {
    if (event.type === "turn/end") {
      const decision = policy.turnEnd(session.id, event.data?.reason?.kind, { child: session.header?.parentSession !== undefined });
      if (decision.kind === "none") return;
      const where = `session=${session.id} turn=${event.data.turn}`;
      switch (decision.kind) {
        case "child":
          trace.write("info", `[auto-continue] skip-child ${where} parent=${session.header.parentSession}`);
          return;
        case "cap":
          trace.write("info", `[auto-continue] cap ${where} continuation=${decision.continuation}/${options.maxContinuations}`);
          return;
        case "continue": {
          // The decision and the count stay synchronous; only the queueing is deferred. A synchronous
          // `agent.followup(...)` here appends inside this dispatch and the session rejects the reentrant
          // append; `setImmediate` runs the queueing after the append is published.
          const userMessagesAtSchedule = userMessageCounts.get(session.id) ?? 0;
          setImmediate(() => {
            if (disposedSessions.has(session)) {
              trace.write("info", `[auto-continue] skip disposed ${where}`);
              return;
            }
            if ((userMessageCounts.get(session.id) ?? 0) !== userMessagesAtSchedule) {
              trace.write("info", `[auto-continue] skip user-message ${where}`);
              return;
            }
            const agent = ctx.agents.get(session.id);
            if (agent === undefined || agent.session !== session) {
              trace.write("warn", `[auto-continue] skip no-agent ${where}`);
              return;
            }
            try {
              agent.followup(continuationMessage(options.message, decision.continuation, options.maxContinuations));
            } catch (error) {
              trace.write("warn", `[auto-continue] followup-failed ${where} continuation=${decision.continuation}/${options.maxContinuations}: ${error.message}`);
              return;
            }
            trace.write("info", `[auto-continue] continue ${where} continuation=${decision.continuation}/${options.maxContinuations}`);
          });
          return;
        }
        default:
          throw new Error(`auto-continue: unknown decision ${decision.kind}`);
      }
    }
    if (event.type === "user/message" && event.data?.source?.kind === "user") {
      policy.userMessage(session.id);
      userMessageCounts.set(session.id, (userMessageCounts.get(session.id) ?? 0) + 1);
      const agent = ctx.agents.get(session.id);
      if (agent === undefined || agent.session !== session) return;
      for (const queued of [...agent.inbox.nextTurn]) {
        if (queued.source?.kind !== SOURCE_KIND) continue;
        if (agent.inbox.remove(queued.id)) {
          trace.write("info", `[auto-continue] drop-queued session=${session.id} id=${queued.id}`);
        }
      }
    }
  });
  ctx.on("session/disposed", (session) => {
    disposedSessions.add(session);
    userMessageCounts.delete(session.id);
    policy.forget(session.id);
  });
}

export { name, inject, apply };