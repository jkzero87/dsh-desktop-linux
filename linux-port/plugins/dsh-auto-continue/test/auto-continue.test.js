import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_MESSAGE, apply, resolveConfig } from "../lib/index.js";
import { SOURCE_KIND } from "../lib/policy.js";

const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/65177965-seq628-631.json", import.meta.url), "utf8"));
const SESSION_ID = "65177965-80b1-4401-897b-7032ef98ba4e";

/** Let the event loop reach the check phase, where the plugin defers its follow-up. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A host stand-in: records listeners, follow-ups, the agent inbox and the trace file. */
function harness({ parentSession, config } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "auto-continue-"));
  const listeners = {};
  const followed = [];
  let nextTurn = [];
  const session = { id: SESSION_ID, header: parentSession === undefined ? {} : { parentSession } };
  const agent = {
    session,
    followup: (message) => { nextTurn = [message, ...nextTurn]; followed.push(message); },
    inbox: {
      get nextTurn() { return nextTurn; },
      remove: (messageId) => {
        const found = nextTurn.some((message) => message.id === messageId);
        nextTurn = nextTurn.filter((message) => message.id !== messageId);
        return found;
      },
    },
  };
  const ctx = {
    on: (event, listener) => { (listeners[event] ??= []).push(listener); },
    logger: { info() {}, warn() {} },
    dshHomePath: (relative) => path.join(home, relative),
    agents: { get: (id) => (id === SESSION_ID ? agent : undefined) },
  };
  apply(ctx, config);
  let seq = 700;
  const log = (event) => { for (const listener of listeners["session/event"]) listener(session, event); };
  return {
    agent,
    followed,
    listeners,
    log,
    /** Log one `turn/end` with the given reason kind, as the loop records it. */
    turnEnd: (turn, reasonKind) => { log({ type: "turn/end", seq: seq++, data: { turn, reason: { kind: reasonKind } } }); },
    /** Log one real user message, as the loop records it when the driver claims it. */
    userWrites: (message) => {
      const data = message ?? { role: "user", content: [{ type: "text", text: "sigue" }], source: { kind: "user" }, id: randomUUID() };
      log({ type: "user/message", seq: seq++, data });
    },
    trace: () => fs.readFileSync(path.join(home, "logs/auto-continue.log"), "utf8").trim().split("\n"),
  };
}

test("the real 65177965 turn/end (seq 631, max-tokens) queues the continuation for a new turn", async () => {
  const h = harness();
  h.log(structuredClone(fixture.events.at(-1)));
  await flush();
  assert.equal(h.followed.length, 1);
  assert.equal(h.followed[0].source.kind, SOURCE_KIND);
  assert.match(h.trace().at(-1), new RegExp(`\\[auto-continue\\] continue session=${SESSION_ID} turn=2 continuation=1/3$`, "u"));
});

test("the follow-up is not queued inside the turn/end handler; it is queued after setImmediate", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  assert.equal(h.followed.length, 0);
  await flush();
  assert.equal(h.followed.length, 1);
  assert.deepEqual(h.agent.inbox.nextTurn, [h.followed[0]]);
  assert.match(h.trace().at(-1), new RegExp(`\\[auto-continue\\] continue session=${SESSION_ID} turn=2 continuation=1/3$`, "u"));
});

test("a real user message between the turn/end and the deferred follow-up skips the queueing", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  h.userWrites();
  await flush();
  assert.equal(h.followed.length, 0);
  assert.match(h.trace().at(-1), new RegExp(`\\[auto-continue\\] skip user-message session=${SESSION_ID} turn=2$`, "u"));
});

test("a session disposed between the turn/end and the deferred follow-up skips the queueing", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  for (const listener of h.listeners["session/disposed"]) listener(h.agent.session);
  await flush();
  assert.equal(h.followed.length, 0);
  assert.match(h.trace().at(-1), new RegExp(`\\[auto-continue\\] skip disposed session=${SESSION_ID} turn=2$`, "u"));
});

test("(a) a max-tokens turn end queues one follow-up with the plugin source kind", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 1);
  const [message] = h.followed;
  assert.equal(message.role, "user");
  assert.deepEqual(message.content, [{ type: "text", text: DEFAULT_MESSAGE }]);
  assert.equal(message.source.kind, "auto-continue");
  assert.equal(message.source.form, "notice");
  assert.match(message.id, /^[0-9a-f-]{36}$/u);
  assert.ok(Object.isFrozen(message));
  assert.deepEqual(h.agent.inbox.nextTurn, [message]);
  assert.match(h.trace().at(-1), new RegExp(`\\[auto-continue\\] continue session=${SESSION_ID} turn=2 continuation=1/3$`, "u"));
});

test("(a) a second consecutive max-tokens turn end continues with count 2", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  h.turnEnd(3, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 2);
  assert.deepEqual(h.followed.map((m) => m.source.summary), [
    "Output limit reached: automatic continuation 1/3",
    "Output limit reached: automatic continuation 2/3",
  ]);
});

test("(a) at the cap no follow-up is queued and one cap line is traced", async () => {
  const h = harness({ config: { maxContinuations: 2 } });
  h.turnEnd(2, "max-tokens");
  h.turnEnd(3, "max-tokens");
  h.turnEnd(4, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 2);
  const caps = h.trace().filter((line) => line.includes("] cap "));
  assert.equal(caps.length, 1);
  assert.match(caps[0], /\[auto-continue\] cap session=\S+ turn=4 continuation=2\/2$/u);
});

test("the message text is the one the task specifies", () => {
  assert.equal(DEFAULT_MESSAGE, "Your previous turn stopped at the output token limit. Do not restate or re-plan: continue the same task from where it stopped and make the next tool call directly.");
});

test("(b) a turn end whose reason is not max-tokens resets the count", async () => {
  for (const reasonKind of ["completed", "aborted", "error", "blocked"]) {
    const h = harness();
    h.turnEnd(2, "max-tokens");
    h.turnEnd(3, reasonKind);
    h.turnEnd(4, "max-tokens");
    await flush();
    assert.equal(h.followed.length, 2, reasonKind);
    assert.equal(h.followed.at(-1).source.summary, "Output limit reached: automatic continuation 1/3", reasonKind);
  }
});

test("(c) a user message while the follow-up is queued drops it and keeps the user message", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 1);
  assert.equal(h.agent.inbox.nextTurn.length, 1);
  // The user's message is queued ahead of the follow-up, then the driver claims it and logs it.
  const userMessage = { role: "user", content: [{ type: "text", text: "sigue" }], source: { kind: "user" }, id: randomUUID() };
  h.agent.followup(userMessage);
  assert.deepEqual(h.agent.inbox.nextTurn.map((m) => m.source.kind), ["user", "auto-continue"]);
  h.agent.inbox.remove(userMessage.id);
  h.userWrites(userMessage);
  assert.deepEqual(h.agent.inbox.nextTurn, []);
  const last = h.trace().at(-1);
  assert.match(last, /\[auto-continue\] drop-queued session=\S+ id=\S+$/u);
  assert.ok(last.includes(h.followed[0].id), "the drop must target the queued follow-up, not the user message");
});

test("(c) a real user message resets the count", async () => {
  const h = harness();
  for (let i = 0; i < 4; i += 1) h.turnEnd(2, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 3);
  h.userWrites();
  h.turnEnd(3, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 4);
  assert.equal(h.followed.at(-1).source.summary, "Output limit reached: automatic continuation 1/3");
});

test("the plugin's own continuation message does not reset the count", async () => {
  const h = harness();
  h.turnEnd(2, "max-tokens");
  await flush();
  // The driver claims the follow-up: it leaves the inbox and logs as an auto-continue user/message.
  const [queued] = h.agent.inbox.nextTurn;
  h.agent.inbox.remove(queued.id);
  h.log({ type: "user/message", seq: 900, data: queued });
  h.turnEnd(3, "max-tokens");
  await flush();
  assert.equal(h.followed.length, 2);
  assert.equal(h.followed.at(-1).source.summary, "Output limit reached: automatic continuation 2/3");
});

test("(d) no agent/turn-stopping handler is registered anymore", () => {
  const h = harness();
  assert.equal(h.listeners["agent/turn-stopping"], undefined);
  assert.ok(Array.isArray(h.listeners["session/event"]));
});

test("a subagent or delegated session is left alone and traced", () => {
  const h = harness({ parentSession: "parent-session-id" });
  h.turnEnd(2, "max-tokens");
  assert.equal(h.followed.length, 0);
  assert.match(h.trace().at(-1), /\[auto-continue\] skip-child session=\S+ turn=2 parent=parent-session-id$/u);
});

test("misconfiguration fails at load", () => {
  assert.deepEqual(resolveConfig(undefined), { maxContinuations: 3, message: DEFAULT_MESSAGE, traceFile: "logs/auto-continue.log" });
  assert.throws(() => resolveConfig({ maxContinuations: 0 }), /maxContinuations/u);
  assert.throws(() => resolveConfig({ maxContinuations: 1.5 }), /maxContinuations/u);
  assert.throws(() => resolveConfig({ message: " " }), /message/u);
  assert.throws(() => resolveConfig({ traceFile: "" }), /traceFile/u);
});