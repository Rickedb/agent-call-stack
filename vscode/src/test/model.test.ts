import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { MAX_NODES, Model, Session } from '../model'
import type { Ev } from '../types'

let t = 0
const ev = (e: Partial<Ev> & Pick<Ev, 'kind'>): Ev => ({ v: 1, t: (t += 10), sid: 's', ...e })
const run = (...events: Ev[]) => {
  const s = new Session('s')
  for (const e of events) s.apply(e)
  return s
}
const byName = (s: Session, name: string) => s.nodes.find(n => n.name === name)

test('a prompt, a tool call and its result make a tree of two rows', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'list files', input: 'list files' }),
    ev({ kind: 'tool_pre', tool: 'Bash', arg: 'ls', toolUseId: 'u1', input: 'command: ls' }),
    ev({ kind: 'tool_post', tool: 'Bash', toolUseId: 'u1', output: 'a\nb' }),
    ev({ kind: 'stop', output: 'Two files.' }),
  )
  assert.equal(s.nodes.length, 2)
  const [prompt, tool] = s.nodes
  assert.equal(prompt?.status, 'ok')
  assert.equal(prompt?.output, 'Two files.')
  assert.equal(tool?.parent, prompt?.id)
  assert.equal(tool?.status, 'ok')
  assert.equal(tool?.output, 'a\nb')
  assert.ok((tool?.end ?? 0) > (tool?.start ?? 1))
})

test('without call ids, equal calls pair with their results oldest first', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'p' }),
    ev({ kind: 'tool_pre', tool: 'read', fp: 'same', arg: 'first' }),
    ev({ kind: 'tool_pre', tool: 'read', fp: 'same', arg: 'second' }),
    ev({ kind: 'tool_post', tool: 'read', fp: 'same', output: 'one' }),
    ev({ kind: 'tool_fail', tool: 'read', fp: 'same', output: 'two' }),
  )
  const calls = s.nodes.filter(n => n.kind === 'tool')
  assert.deepEqual(calls.map(n => [n.status, n.output]), [['ok', 'one'], ['err', 'two']])
})

test('a call that never got a result is failed when the prompt ends', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'p' }),
    ev({ kind: 'tool_pre', tool: 'rm', toolUseId: 'u9' }),
    ev({ kind: 'stop' }),
  )
  const call = byName(s, 'rm')
  assert.equal(call?.status, 'err')
  assert.match(call?.output ?? '', /no result recorded/)
})

test('a subagent started with an id gets the calls made inside it', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'p' }),
    ev({ kind: 'tool_pre', tool: 'runSubagent', arg: 'find auth', input: 'look for login' }),
    ev({ kind: 'agent_start', agentId: 'ag1', agentType: 'Explore' }),
    ev({ kind: 'tool_pre', tool: 'grep', agentId: 'ag1', toolUseId: 'u1', arg: 'auth' }),
    ev({ kind: 'tool_post', tool: 'grep', agentId: 'ag1', toolUseId: 'u1', output: 'hit' }),
    ev({ kind: 'agent_stop', agentId: 'ag1', agentType: 'Explore', output: 'found it' }),
  )
  const agent = byName(s, 'Explore')
  assert.equal(agent?.kind, 'agent')
  assert.equal(agent?.arg, 'find auth')
  assert.equal(agent?.input, 'look for login')
  assert.equal(agent?.status, 'ok')
  assert.equal(agent?.output, 'found it')
  assert.equal(byName(s, 'grep')?.parent, agent?.id)
  // The spawn call itself is not a row: the subagent is.
  assert.equal(byName(s, 'runSubagent'), undefined)
})

test('a subagent started without an id is bound by its first call and its stop', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'p' }),
    ev({ kind: 'agent_start', agentType: 'Explore' }),
    ev({ kind: 'tool_pre', tool: 'grep', agentId: 'late-id', toolUseId: 'u1' }),
    ev({ kind: 'agent_stop', agentId: 'late-id', agentType: 'Explore' }),
  )
  const agents = s.nodes.filter(n => n.kind === 'agent')
  assert.equal(agents.length, 1)
  assert.equal(agents[0]?.status, 'ok')
  assert.equal(byName(s, 'grep')?.parent, agents[0]?.id)
})

test('two waiting subagents are bound oldest first', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'p' }),
    ev({ kind: 'agent_start', agentType: 'A' }),
    ev({ kind: 'agent_start', agentType: 'B' }),
    ev({ kind: 'agent_stop', agentId: 'x', agentType: 'B' }),
  )
  assert.equal(byName(s, 'B')?.status, 'ok')
  assert.equal(byName(s, 'A')?.status, 'run')
})

test('a subagent spawned by a subagent hangs under it', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'p' }),
    ev({ kind: 'agent_start', agentId: 'outer', agentType: 'Outer' }),
    ev({ kind: 'tool_pre', tool: 'runSubagent', agentId: 'outer', arg: 'inner job' }),
    ev({ kind: 'agent_start', agentId: 'inner', agentType: 'Inner' }),
  )
  assert.equal(byName(s, 'Inner')?.parent, byName(s, 'Outer')?.id)
})

test('hooks installed mid-chat still draw: a result with no call, a call with no prompt', () => {
  const s = run(ev({ kind: 'tool_post', tool: 'Bash', output: 'x' }), ev({ kind: 'tool_pre', tool: 'Read', toolUseId: 'r' }))
  assert.equal(s.nodes[0]?.kind, 'prompt')
  assert.equal(s.nodes[0]?.arg, '(earlier activity)')
  assert.equal(byName(s, 'Bash')?.status, 'ok')
  assert.equal(byName(s, 'Read')?.status, 'run')
})

test('a new prompt ends the one before it', () => {
  const s = run(ev({ kind: 'prompt', arg: 'one' }), ev({ kind: 'stop' }), ev({ kind: 'prompt', arg: 'two' }))
  assert.deepEqual(s.nodes.map(n => n.status), ['ok', 'run'])
})

test('the oldest prompts are dropped past the limit, the running one kept', () => {
  const s = new Session('s')
  for (let i = 0; i < MAX_NODES; i++) {
    s.apply(ev({ kind: 'prompt', arg: `p${i}` }))
    s.apply(ev({ kind: 'tool_pre', tool: 'x', toolUseId: `u${i}` }))
    s.apply(ev({ kind: 'stop' }))
  }
  assert.ok(s.nodes.length <= MAX_NODES)
  assert.equal(s.nodes.filter(n => n.kind === 'prompt').at(-1)?.arg, `p${MAX_NODES - 1}`)
  assert.ok(!s.nodes.some(n => n.arg === 'p0'))
})

test('sessions are told apart and filtered by folder', () => {
  const m = new Model()
  m.apply({ v: 1, t: 1, sid: 'a', cwd: '/w/one', kind: 'prompt', arg: 'a' })
  m.apply({ v: 1, t: 2, sid: 'b', cwd: '/w/two', kind: 'prompt', arg: 'b' })
  assert.deepEqual(m.list().map(s => s.id), ['b', 'a'])
  assert.deepEqual(m.list(['/w/one']).map(s => s.id), ['a'])
  assert.deepEqual(m.list(['/w']).map(s => s.id), ['b', 'a'])
})

test('a cancel ends the running prompt and what runs under it, as interrupted, at the moment of the cancel', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'long job' }),
    ev({ kind: 'tool_pre', tool: 'Bash', arg: 'sleep', toolUseId: 'u1' }),
  )
  const prompt = s.nodes[0] as NonNullable<(typeof s.nodes)[0]>
  s.interrupt(prompt.start + 500)
  assert.deepEqual([prompt.status, prompt.why, prompt.end], ['err', 'interrupted', prompt.start + 500])
  const call = byName(s, 'Bash')
  assert.deepEqual([call?.status, call?.end, call?.output], ['err', prompt.start + 500, '(no result recorded)'])
})

test('a message sent long after a cancel is read becomes a prompt, with what came after it', () => {
  const at = (ms: number, e: Parameters<typeof ev>[0]) => ({ ...ev(e), t: 5_000_000 + ms })
  const s = run(
    at(0, { kind: 'prompt', arg: 'first' }),
    at(100, { kind: 'tool_pre', tool: 'Bash', arg: 'sleep', toolUseId: 'u1' }),
    at(10_000, { kind: 'prompt', arg: 'second' }),
    at(10_100, { kind: 'tool_pre', tool: 'Read', arg: 'a.ts', toolUseId: 'u2' }),
  )
  const first = s.nodes[0] as NonNullable<(typeof s.nodes)[0]>
  // Nothing yet tells of a cancel: the second message is drawn as a steer of the first prompt.
  assert.deepEqual(s.nodes.map(n => [n.kind, n.name]), [['prompt', 'Prompt'], ['tool', 'Bash'], ['event', 'Steering'], ['tool', 'Read']])
  const cancelAt = first.start + 500
  s.interrupt(cancelAt)
  assert.deepEqual([first.status, first.why, first.end], ['err', 'interrupted', cancelAt])
  assert.deepEqual([byName(s, 'Bash')?.status, byName(s, 'Bash')?.end], ['err', cancelAt])
  // The message sent after the cancel is the next prompt, and holds the call that followed it.
  const second = s.nodes.find(n => n.arg === 'second') as NonNullable<(typeof s.nodes)[0]>
  assert.deepEqual([second.kind, second.name, second.parent, second.status, second.why], ['prompt', 'Prompt', undefined, 'run', undefined])
  assert.equal(s.root, second.id)
  assert.equal(byName(s, 'Read')?.parent, second.id)
  assert.equal(byName(s, 'Bash')?.parent, first.id)
  // Told again, it changes nothing.
  s.interrupt(cancelAt)
  assert.equal(s.nodes.filter(n => n.kind === 'prompt').length, 2)
})

test('a cancel that a message follows at once is how the chat steers: the prompt goes on, and the message is in it', () => {
  const at = (ms: number, e: Parameters<typeof ev>[0]) => ({ ...ev(e), t: 5_000_000 + ms })
  const s = run(
    at(0, { kind: 'prompt', arg: 'read a file' }),
    at(100, { kind: 'tool_pre', tool: 'view', arg: 'a.ts', toolUseId: 'u1' }),
    // The chat cancels the request, and sends the new message half a second later.
    at(4500, { kind: 'prompt', arg: 'actually read two files', input: 'actually read two files' }),
    at(4600, { kind: 'tool_pre', tool: 'view', arg: 'b.ts', toolUseId: 'u2' }),
  )
  const first = s.nodes[0] as NonNullable<(typeof s.nodes)[0]>
  s.interrupt(5_000_000 + 4000)
  assert.deepEqual([first.status, first.why], ['run', undefined])
  assert.equal(s.nodes.filter(n => n.kind === 'prompt').length, 1)
  assert.deepEqual(s.nodes.map(n => n.name), ['Prompt', 'view', 'Steering', 'view'])
  assert.ok(s.nodes.filter(n => n.name === 'view').every(n => n.parent === first.id))
  // Settled: not before a steer could follow.
  assert.equal(s.cancelSettled(5_000_000 + 4000, 5_000_000 + 5000), false)
  assert.equal(s.cancelSettled(5_000_000 + 4000, 5_000_000 + 7500), true)
})

test('a message sent while a prompt runs is a Steering row inside it, not a new prompt', () => {
  const s = run(
    ev({ kind: 'prompt', arg: 'first', input: 'first' }),
    ev({ kind: 'tool_pre', tool: 'Bash', arg: 'ls', toolUseId: 'u1' }),
    ev({ kind: 'prompt', arg: 'also check the tests', input: 'also check the tests' }),
    ev({ kind: 'tool_post', tool: 'Bash', toolUseId: 'u1', output: 'x' }),
    ev({ kind: 'stop', output: 'done' }),
  )
  assert.equal(s.nodes.filter(n => n.kind === 'prompt').length, 1)
  const steer = s.nodes.find(n => n.name === 'Steering') as NonNullable<(typeof s.nodes)[0]>
  assert.deepEqual([steer.kind, steer.parent, steer.arg, steer.input, steer.status], ['event', s.root, 'also check the tests', 'also check the tests', 'ok'])
  assert.equal(s.nodes[0]?.status, 'ok')
})

test('a message after a long quiet is a prompt of its own, even if the one before never got its Stop', () => {
  const s = new Session('s')
  s.apply(ev({ kind: 'prompt', arg: 'old' }))
  s.apply({ ...ev({ kind: 'prompt', arg: 'much later' }), t: s.lastT + 11 * 60_000 })
  assert.deepEqual(s.nodes.map(n => n.kind), ['prompt', 'prompt'])
})

test('a prompt that was stopped normally is not marked by a cancel in the log, and a cancel is told once', () => {
  const s = run(ev({ kind: 'prompt', arg: 'done' }), ev({ kind: 'stop', output: 'ok' }))
  const prompt = s.nodes[0] as NonNullable<(typeof s.nodes)[0]>
  s.interrupt(prompt.start + 1)
  assert.deepEqual([prompt.status, prompt.why], ['ok', undefined])

  const c = run(ev({ kind: 'prompt', arg: 'cancelled' }))
  const p = c.nodes[0] as NonNullable<(typeof c.nodes)[0]>
  c.interrupt(p.start + 3)
  c.interrupt(p.start + 3)
  c.interrupt(p.start + 9)
  assert.deepEqual([p.status, p.why, p.end], ['err', 'interrupted', p.start + 3])
  // Nothing began before it: nothing to mark.
  run(ev({ kind: 'prompt', arg: 'late' })).interrupt(1)
})

test("a subagent's own session is merged under its row in the chat that started it, whichever came first", () => {
  const parent = 'chat'
  const agent = 'ag-1'
  const mk = (sid: string, kind: Ev['kind'], t: number, more: Partial<Ev> = {}): Ev => ({ v: 1, sid, kind, t, ...more })
  const own = (m: Model) => {
    m.apply(mk(agent, 'prompt', 3000, { agentId: agent, agentType: 'helper', arg: 'count tests' }))
    m.apply(mk(agent, 'tool_pre', 4000, { agentId: agent, tool: 'Bash', toolUseId: 'b1', arg: 'cd vscode && git log' }))
    m.apply(mk(agent, 'tool_post', 5000, { agentId: agent, tool: 'Bash', toolUseId: 'b1', output: 'ok' }))
    m.apply(mk(agent, 'agent_stop', 6000, { agentId: agent, agentType: 'helper' }))
  }
  const chat = (m: Model) => {
    m.apply(mk(parent, 'prompt', 1000, { arg: 'go' }))
    m.apply(mk(parent, 'agent_start', 2000, { agentId: agent, agentType: 'helper' }))
  }
  for (const order of ['chat first', 'agent first']) {
    const m = new Model()
    if (order === 'chat first') (chat(m), own(m))
    else (own(m), chat(m))
    assert.deepEqual([...m.sessions.keys()], [parent], order)
    const s = m.sessions.get(parent)!
    const a = s.nodes.find(n => n.kind === 'agent')
    assert.equal(a?.name, 'helper', order)
    assert.equal(a?.status, 'ok', order)
    // The call hangs under the subagent, and the subagent's prompt is not a second prompt.
    assert.equal(s.nodes.find(n => n.kind === 'tool')?.parent, a?.id, order)
    assert.equal(s.nodes.filter(n => n.kind === 'prompt').length, 1, order)
  }
  // A subagent whose chat is never seen stays a session of its own.
  const lone = new Model()
  own(lone)
  assert.deepEqual([...lone.sessions.keys()], [agent])
})

test('a file call keeps its whole path and gets a relative one for its row, from the session folder', () => {
  const s = new Session('s')
  const at = (e: Partial<Ev> & Pick<Ev, 'kind'>) => s.apply(ev({ cwd: '/work/proj', ...e }))
  at({ kind: 'prompt', arg: 'p' })
  at({ kind: 'tool_pre', tool: 'view', toolUseId: 'a', arg: '/work/proj/src/a.ts', touch: { op: 'read', paths: ['/work/proj/src/a.ts'] } })
  at({ kind: 'tool_pre', tool: 'view', toolUseId: 'b', arg: '/etc/hosts', touch: { op: 'read', paths: ['/etc/hosts'] } })
  const [a, b] = s.nodes.filter(n => n.kind === 'tool')
  assert.equal(a?.arg, '/work/proj/src/a.ts')
  assert.equal(a?.argShort, 'src/a.ts')
  assert.equal(b?.argShort, undefined)
})
