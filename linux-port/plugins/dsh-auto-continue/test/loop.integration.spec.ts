// Run with test/run-loop-integration.sh: it copies this file into packages/core/agent-loop/tests (relative imports below assume that place), runs vitest on it and removes the copy.
// dsh-auto-continue against the real agent loop with the upstream MockAdapter.
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, maxTokensResponse, textResponse } from './mock-adapter.ts'
// @ts-expect-error -- plain JS plugin outside the workspace
import * as AutoContinue from '../../../../linux-port/plugins/dsh-auto-continue/lib/index.js'

async function harness(adapter: MockAdapter, trace: string) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(AutoContinue, { traceFile: trace })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}
/** Resolve once `ends` holds `count` turn/end events; after 5 s reject with a clear message. The continuation
 * turn is opened by the follow-up the plugin defers with setImmediate, which runs after the first idle, so
 * waiting on idle would assert before the continuation turn exists. */
function waitForEnds(ctx: Context, ends: unknown[], count: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let dispose: (() => void) | undefined
    let giveUp: ReturnType<typeof setTimeout> | undefined
    const finish = (error?: Error) => {
      dispose?.()
      if (giveUp !== undefined) clearTimeout(giveUp)
      if (error === undefined) resolve()
      else reject(error)
    }
    dispose = ctx.on('session/event', () => { if (ends.length >= count) finish() })
    giveUp = setTimeout(() => finish(new Error(`waitForEnds: timed out after 5 s waiting for ${count} turn/end events (got ${ends.length})`)), 5000)
    if (ends.length >= count) finish()
  })
}
const say = (agent: Agent, text: string) => agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))

it('real loop: a cut turn is continued in a new turn via followup, and the next request carries the message', async () => {
  const adapter = new MockAdapter([maxTokensResponse('first half'), textResponse('second half')])
  const ctx = await harness(adapter, join(mkdtempSync(join(tmpdir(), 'auto-continue-loop-')), 'trace.log'))
  const agent = await ctx.agentLoop.create(SessionId('a1'), { provider: 'mock', model: 'mock' })
  const ends: unknown[] = []
  ctx.on('session/event', (_s, e) => { if (e.type === 'turn/end') ends.push(e.data) })
  say(agent, 'go')
  await waitForEnds(ctx, ends, 2)
  expect(adapter.requests).toHaveLength(2)
  const last = adapter.requests[1]!.messages.at(-1) as { role: string, content: unknown, source: { kind: string } }
  expect(last.role).toBe('user')
  expect(last.source.kind).toBe('auto-continue')
  expect(last.content).toEqual([{ type: 'text', text: AutoContinue.DEFAULT_MESSAGE }])
  expect(ends).toEqual([{ turn: 1, reason: { kind: 'max-tokens' } }, { turn: 2, reason: { kind: 'completed' } }])
}, 10000)

it('real loop: three continuations, the fourth cut waits; a user message resets the count', async () => {
  const adapter = new MockAdapter([1, 2, 3, 4].map(n => maxTokensResponse('cut ' + n)).concat([maxTokensResponse('cut after user'), textResponse('done')]))
  const ctx = await harness(adapter, join(mkdtempSync(join(tmpdir(), 'auto-continue-loop-')), 'trace.log'))
  const agent = await ctx.agentLoop.create(SessionId('a2'), { provider: 'mock', model: 'mock' })
  const ends: unknown[] = []
  ctx.on('session/event', (_s, e) => { if (e.type === 'turn/end') ends.push(e.data) })
  say(agent, 'go')
  await waitForEnds(ctx, ends, 4)
  expect(adapter.requests).toHaveLength(4)
  // A wake sent while the driver is still converging is not latched, so wait for the driver boundary before
  // the user message that resets the count.
  await agent.whenIdle()
  say(agent, 'sigue')
  await waitForEnds(ctx, ends, 6)
  expect(adapter.requests).toHaveLength(6)
}, 10000)
