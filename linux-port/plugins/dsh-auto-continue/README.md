# dsh-auto-continue

A Desktop profile plugin for the Linux port. When a turn ends because it hit the output limit (`max-tokens`), it queues one continuation with `agent.followup(...)`, so the task goes on in a new turn without the user typing `continue`.

## What it does

- **Hook.** The logged `session/event` `turn/end` whose reason is `max-tokens` (`packages/core/session/src/types.ts`). The agent is resolved with `ctx.agents.get(session.id)` and the continuation is queued with `agent.followup(...)` (`packages/core/agent/src/runtime-types.ts`), the same call the schedule plugin makes (`packages/schedule/schedule/src/runtime.ts`). An in-turn steer is not used: the core's sticky max-tokens rule closes the turn with `max-tokens` anyway (`packages/core/agent-loop/src/agent.ts` keeps the turn outcome once any step hit the ceiling), so a steered step would only spend a step on a turn that is closing.
- **Trigger.** It continues only on a `turn/end` whose reason is `max-tokens`. A completed turn, an aborted turn and an error reset the count instead.
- **Deferred queueing.** `agent.followup(...)` appends the message to the session, and the session rejects a reentrant append while the `turn/end` event is being published, so the continuation is scheduled with `setImmediate` and runs after that append is published. Before queueing it re-checks that the session was not disposed, that no real user message arrived after the `turn/end`, and that the agent still resolves; skips and failures are traced, never silent.
- **Message.** A `user/message` with source `{kind: "auto-continue", form: "notice", summary: "Output limit reached: automatic continuation n/3"}` and this text: `Your previous turn stopped at the output token limit. Do not restate or re-plan: continue the same task from where it stopped and make the next tool call directly.` The loop logs it, so it can be rebuilt from the session log, and the chat renders it as an injected notice, not as a user prompt.
- **Cap.** At most `maxContinuations` consecutive continuations (default 3). The count resets on a `turn/end` whose reason is not `max-tokens` and on a `user/message` with source kind `user`. The plugin's own message does not reset it. At the cap, the turn closes and waits for the user.
- **User takeover.** When a real user message arrives while the plugin's follow-up is still queued in `agent.inbox.nextTurn`, the queued follow-up is removed with `agent.inbox.remove(...)`, so only the user's message runs.
- **Children.** Sessions with `header.parentSession` (subagents and other delegated sessions) are left alone.
- **Trace.** Each decision appends one line to `traceFile` (default `logs/auto-continue.log` under the DeepSeek Harness home), as dsh-cite-sources does. The forms are:
  - `continue session=<id> turn=<n> continuation=<k>/<cap>`
  - `cap ...`
  - `skip-child ... parent=<id>`
  - `drop-queued session=<id> id=<message-id>`
  - `skip disposed ...`, `skip user-message ...`, `skip no-agent ...` (the deferred queueing's re-checks)
  - `followup-failed ...` (the deferred `agent.followup(...)` threw)

## Why

On 2026-11-24, session `65177965` turn 2 ended with `max-tokens` at seq 631 (19:44:41). Step 6 reasoned 26081 characters and was cut inside its first `edit` call; the app then sat idle until the user ran `/compact` and typed `continue` 1.4 min later.

The limit reached was the server context, not the 61440-token per-response `maxTokens`. The request header carried `maxTokens: 61440` and `reasoningEffort: medium`; the step produced 8381 output tokens on a 57152-token prompt. llama-server (`-c 65536`) logged task 108649 with `stop processing: n_tokens = 65535, truncated = 1`.

The continuation request therefore starts at a full context. The upstream pre-step compaction (`agent/pre-step` pressure, `packages/compaction/compaction-basic/src/index.ts:157-175`, run by the profile's compaction-select row) is what makes room for it; it runs at the first step of the continuation's new turn. In the same session it fired at totals of 58414 and 58810. `test/loop.compaction.integration.spec.ts` runs the installed dsh-compaction-select with the profile's values (threshold 57344). A step cut at 65230 tokens is compacted in the continuation turn's first `agent/pre-step` before its request, which goes out at 27678 tokens. A summarizer whose output is rejected twice leaves the continuation above the window, and that path is not covered.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `maxContinuations` | 3 | Consecutive automatic continuations before the turn waits for the user; a completed turn or a user message resets the count. |
| `message` | the text above | The continuation text. |
| `traceFile` | `logs/auto-continue.log` | Trace file, relative to the DeepSeek Harness home or absolute. |

## Install and test

```sh
npm test                 # node --test: decisions driven by the real 65177965 turn/end event (test/fixtures)
npm run test:loop        # the plugin inside the real upstream agent loop (vitest), including the near-full context case
                         # with the installed dsh-compaction-select; add -- --silent=false to print its trace
./install_desktop.sh     # refuses to run while the app has DSH_HOME open; backs up and restores the profile on failure
../../../apps/desktop/scripts/smoke-linux-profile.sh
```

The fixture keeps every field the plugin reads verbatim. The reasoning text is cut and the stream delta arrays are dropped, because this repository is public.

## Upstream merges

The plugin touches no upstream file. After an upstream merge, check:
- that `turn/end` still carries `{turn, reason}` and that the turn-end reason map still names `max-tokens`;
- that `agent.followup(...)` still queues a next-turn message and `agent.inbox` still exposes `nextTurn` and `remove(...)`;
- that subagent sessions still carry `header.parentSession`;
- that the `engines.dsh` range in `package.json` covers the new runtime version. Otherwise the profile skips the bundle, and `smoke-linux-profile.sh` reports the skip.