import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { Session } from '../model'
import { reportOf } from '../stats'
import { NOTE_KEEP, ParsedTranscript, TranscriptReader } from '../transcript'
import type { Ev, Node } from '../types'
import { renderBody, type View } from '../render'

const T = (s: string) => Date.parse(`2026-01-01T00:00:${s}Z`)
const entry = (type: string, timestamp: string, data: object, id = type) =>
  JSON.stringify({ id, type, timestamp: `2026-01-01T00:00:${timestamp}Z`, data })
const lines = (...items: string[]) => items.join('\n') + '\n'

test('Copilot transcript assistant messages become timed thinking and reply notes', () => {
  const parsed = new ParsedTranscript()
  const text = lines(
    entry('user.message', '00.000', { content: 'inspect this' }),
    entry('assistant.turn_start', '01.000', { turnId: '1' }),
    entry('assistant.message', '03.000', { reasoningText: 'I should inspect the file.', content: 'I will read it.' }, 'm1'),
    entry('tool.execution_start', '04.000', { toolName: 'read_file' }),
    entry('assistant.turn_start', '05.000', { turnId: '2' }),
    entry('assistant.message', '07.000', { reasoningText: '', content: 'The file is valid.' }, 'm2'),
    entry('assistant.message', '08.000', { reasoningText: '   ', content: '' }, 'empty'),
  )
  parsed.feed(text.slice(0, 100))
  parsed.feed(text.slice(100, -1))
  assert.equal(parsed.notes.length, 3)
  parsed.feed(text.slice(-1))
  assert.deepEqual(
    parsed.notes.map(n => [n.name, n.text, n.start, n.t]),
    [
      ['Thinking', 'I should inspect the file.', T('01.000'), T('03.000')],
      ['Reply', 'I will read it.', T('01.000'), T('03.000')],
      ['Reply', 'The file is valid.', T('05.000'), T('07.000')],
    ],
  )

  const long = new ParsedTranscript()
  long.feed(lines(entry('assistant.message', '01.000', { content: 'x'.repeat(NOTE_KEEP + 1) }, 'long')))
  assert.equal(long.notes[0]?.text.length, NOTE_KEEP)
  assert.equal(long.notes[0]?.len, NOTE_KEEP + 1)
})

test('notes are attached once to their prompt, ordered with calls, and omitted from call counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-transcript-'))
  try {
    const transcript = path.join(dir, 'session.jsonl')
    const agentTranscript = path.join(dir, 'agent.jsonl')
    fs.writeFileSync(
      transcript,
      lines(
        entry('user.message', '00.000', { content: 'inspect this' }),
        entry('assistant.turn_start', '01.000', { turnId: '1' }),
        entry('assistant.message', '03.000', { reasoningText: 'Thinking before the read.', content: 'I will read it.' }, 'm1'),
        entry('assistant.turn_start', '05.000', { turnId: '2' }),
        entry('assistant.message', '07.000', { content: 'The file is valid.' }, 'm2'),
        entry('user.message', '10.000', { content: 'another prompt' }),
        entry('assistant.turn_start', '11.000', { turnId: '3' }),
        entry('assistant.message', '12.000', { content: 'Done.' }, 'm3'),
      ),
    )
    fs.writeFileSync(
      agentTranscript,
      lines(
        entry('assistant.turn_start', '10.500', { turnId: 'agent' }),
        entry('assistant.message', '11.500', { reasoningText: 'Check the matching file.', content: 'Found the file.' }, 'agent-message'),
      ),
    )
    let t = 0
    const ev = (kind: Ev['kind'], more: Partial<Ev> = {}): Ev => ({ v: 1, sid: 's', kind, t: (t += 1000), ...more })
    const s = new Session('s')
    s.apply(ev('prompt', { t: T('00.000'), arg: 'inspect this' }))
    s.apply(ev('tool_pre', { tool: 'Read', toolUseId: 'r', arg: 'file.txt', t: T('04.000') }))
    s.apply(ev('tool_post', { tool: 'Read', toolUseId: 'r', t: T('05.000'), output: 'contents' }))
    s.apply(ev('stop', { t: T('09.000'), transcript }))
    s.apply(ev('prompt', { t: T('10.000'), arg: 'another prompt' }))
    s.apply(ev('agent_start', { t: T('10.200'), agentId: 'a', agentType: 'Explore', transcript: agentTranscript }))
    s.apply(ev('agent_stop', { t: T('12.500'), agentId: 'a', agentType: 'Explore', transcript: agentTranscript }))
    s.apply(ev('stop', { t: T('13.000'), transcript }))

    const reader = new TranscriptReader()
    reader.apply(s)
    reader.apply(s)
    const prompts = s.nodes.filter(n => n.kind === 'prompt')
    const notes = s.nodes.filter(n => n.kind === 'note')
    assert.equal(notes.length, 6)
    assert.ok(notes.slice(0, 3).every(n => n.parent === prompts[0]?.id))
    assert.equal(notes[3]?.parent, prompts[1]?.id)
    const agent = s.nodes.find(n => n.kind === 'agent')
    assert.ok(notes.slice(4).every(n => n.parent === agent?.id))
    assert.deepEqual(notes.slice(0, 3).map(n => n.name), ['Thinking', 'Reply', 'Reply'])
    assert.equal(notes[0]?.output, 'Thinking before the read.')

    const html = renderBody(s, view({ now: T('14.000') }))
    const thinkingAt = html.indexOf('Thinking')
    const readAt = html.indexOf('Read')
    const finalAt = html.indexOf('The file is valid.')
    assert.ok(thinkingAt > 0 && thinkingAt < readAt && readAt < finalAt)
    assert.match(renderBody(s, view({ selected: notes[0]?.id ?? '', now: T('14.000') })), /the model(?:'|&#39;)s thinking between calls/)
    assert.equal(reportOf(prompts[0] as Node, s.nodes.filter(n => n.parent === prompts[0]?.id), T('14.000'))?.calls, 1)
    assert.match(html, /<span class="tint-tool">✓ 2<\/span>/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const view = (over: Partial<View> = {}): View => ({
  mode: 'tree',
  selected: '',
  folded: new Set(),
  shown: new Set(),
  shut: new Set(),
  now: T('14.000'),
  hooksInstalled: true,
  hooksOff: false,
  hasWorkspace: true,
  sessions: [],
  picked: '',
  ...over,
})

test('only a cancel the person made is an abort: other reasons and other entries are not', () => {
  const parsed = new ParsedTranscript()
  parsed.feed(
    lines(
      entry('user.message', '00.000', { content: 'go' }),
      entry('abort', '02.500', { reason: 'user_initiated' }, 'a1'),
      entry('abort', '03.000', { reason: 'something_else' }, 'a2'),
      entry('abort', '04.000', {}, 'a3'),
    ),
  )
  assert.deepEqual(parsed.aborts, [T('02.500')])
})

test('a prompt cancelled before any Stop names no log, so the reader finds the session\'s own and marks the prompt', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'call-stack-'))
  const before = process.env.COPILOT_HOME
  process.env.COPILOT_HOME = home
  try {
    const dir = path.join(home, 'session-state', 'sess')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'events.jsonl'),
      lines(entry('user.message', '00.000', { content: 'go' }), entry('abort', '07.000', { reason: 'user_initiated' })),
    )
    const s = new Session('sess')
    const start = T('00.500')
    s.apply({ v: 1, t: start, sid: 'sess', kind: 'prompt', arg: 'go' })
    s.apply({ v: 1, t: start + 1000, sid: 'sess', kind: 'tool_pre', tool: 'Bash', toolUseId: 'u', arg: 'sleep 60' })
    new TranscriptReader().apply(s)
    const prompt = s.nodes.find(n => n.kind === 'prompt') as Node
    assert.deepEqual([prompt.status, prompt.why, prompt.end], ['err', 'interrupted', T('07.000')])
    assert.equal(s.nodes.find(n => n.kind === 'tool')?.status, 'err')
    // The next draw reads nothing new and changes nothing.
    new TranscriptReader().apply(s)
    assert.equal(prompt.end, T('07.000'))
  } finally {
    if (before === undefined) delete process.env.COPILOT_HOME
    else process.env.COPILOT_HOME = before
  }
})

test("a subagent's thinking and reply, found in the main log, go under its row and not under the prompt", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-transcript-'))
  try {
    const transcript = path.join(dir, 'session.jsonl')
    const line = (type: string, timestamp: string, data: object, id: string, agentId?: string) =>
      JSON.stringify({ id, type, timestamp: `2026-01-01T00:00:${timestamp}Z`, data, ...(agentId ? { agentId } : {}) })
    fs.writeFileSync(
      transcript,
      lines(
        line('assistant.message', '02.000', { content: 'I will ask the helper.' }, 'main-1'),
        line('assistant.message', '05.000', { reasoningText: 'Count the tests.', content: 'Found 4 test files.' }, 'sub-1', 'ag1'),
        // An agent the tree never drew is not the prompt's: its words are left out.
        line('assistant.message', '06.000', { content: 'Hidden helper.' }, 'sub-2', 'unknown'),
        line('assistant.message', '08.000', { content: 'All done.' }, 'main-2'),
      ),
    )
    const s = new Session('s')
    const ev = (kind: Ev['kind'], t: string, more: Partial<Ev> = {}): Ev => ({ v: 1, sid: 's', kind, t: T(t), ...more })
    s.apply(ev('prompt', '00.000', { arg: 'go' }))
    s.apply(ev('agent_start', '03.000', { agentId: 'ag1', agentType: 'call-tree-demo-helper' }))
    s.apply(ev('agent_stop', '07.000', { agentId: 'ag1', agentType: 'call-tree-demo-helper' }))
    s.apply(ev('stop', '09.000', { transcript }))
    new TranscriptReader().apply(s)
    const agent = s.nodes.find(n => n.kind === 'agent')
    const prompt = s.nodes.find(n => n.kind === 'prompt')
    const notes = s.nodes.filter(n => n.kind === 'note')
    assert.deepEqual(notes.filter(n => n.parent === agent?.id).map(n => n.name), ['Thinking', 'Reply'])
    assert.deepEqual(notes.filter(n => n.parent === prompt?.id).map(n => n.output), ['I will ask the helper.', 'All done.'])
    assert.equal(notes.length, 4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the model that ran each prompt and each subagent is read from the agent's log, over the one picked in the chat", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-transcript-'))
  try {
    const transcript = path.join(dir, 'session.jsonl')
    const line = (timestamp: string, data: object, id: string, agentId?: string) =>
      JSON.stringify({ id, type: 'assistant.message', timestamp: `2026-01-01T00:00:${timestamp}Z`, data, ...(agentId ? { agentId } : {}) })
    fs.writeFileSync(
      transcript,
      lines(
        line('02.000', { model: 'gpt-5.4-nano', content: 'first' }, 'm1'),
        line('05.000', { model: 'mai-code-2-flash', content: 'helper' }, 's1', 'ag1'),
        line('12.000', { model: 'gpt-6-luna', content: 'second' }, 'm2'),
      ),
    )
    const s = new Session('s')
    const ev = (kind: Ev['kind'], t: string, more: Partial<Ev> = {}): Ev => ({ v: 1, sid: 's', kind, t: T(t), ...more })
    s.apply(ev('prompt', '00.000', { arg: 'one' }))
    s.apply(ev('agent_start', '03.000', { agentId: 'ag1', agentType: 'helper' }))
    s.apply(ev('agent_stop', '07.000', { agentId: 'ag1', agentType: 'helper' }))
    s.apply(ev('stop', '09.000', { transcript }))
    s.apply(ev('prompt', '10.000', { arg: 'two' }))
    s.apply(ev('stop', '13.000', { transcript }))
    const prompts = s.nodes.filter(n => n.kind === 'prompt')
    prompts.forEach(p => (p.model = 'auto'))
    new TranscriptReader().apply(s)
    assert.deepEqual(prompts.map(p => p.model), ['gpt-5.4-nano', 'gpt-6-luna'])
    assert.equal(s.nodes.find(n => n.kind === 'agent')?.model, 'mai-code-2-flash')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the tokens the API reported are read from the agent's log, the cache taken out of the input, and summed under the prompt and the subagent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-transcript-'))
  try {
    const transcript = path.join(dir, 'session.jsonl')
    const rec = (timestamp: string, id: string, usage: object, agentId?: string) =>
      JSON.stringify({ id, type: 'session.usage_record', timestamp: `2026-01-01T00:00:${timestamp}Z`, data: { usage }, ...(agentId ? { agentId } : {}) })
    const u = (inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number) => ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens })
    const text = lines(
      rec('02.000', 'u1', u(1000, 50, 600, 100)),
      rec('04.000', 'u2', u(200, 10, 0, 0), 'ag1'),
      rec('05.000', 'u3', u(300, 20, 100, 0), 'ag1'),
      rec('08.000', 'u4', u(1100, 30, 1000, 0)),
      rec('08.000', 'u4', u(1100, 30, 1000, 0)),
    )
    fs.writeFileSync(transcript, text)
    const s = new Session('s')
    const ev = (kind: Ev['kind'], t: string, more: Partial<Ev> = {}): Ev => ({ v: 1, sid: 's', kind, t: T(t), ...more })
    s.apply(ev('prompt', '00.000', { arg: 'one' }))
    s.apply(ev('agent_start', '03.000', { agentId: 'ag1', agentType: 'helper' }))
    s.apply(ev('agent_stop', '06.000', { agentId: 'ag1', agentType: 'helper' }))
    s.apply(ev('stop', '09.000', { transcript }))
    const reader = new TranscriptReader()
    reader.apply(s)
    reader.apply(s)
    const prompt = s.nodes.find(n => n.kind === 'prompt') as Node
    assert.deepEqual(prompt.usage, { input: 300 + 100, output: 80, cacheRead: 1600, cacheWrite: 100 })
    assert.deepEqual(s.nodes.find(n => n.kind === 'agent')?.usage, { input: 200 + 200, output: 30, cacheRead: 100, cacheWrite: 0 })
    const report = reportOf(prompt, s.nodes.filter(n => n.parent === prompt.id || n.kind === 'agent'), T('10.000'))
    assert.deepEqual(report?.usage, { input: 800, output: 110, cacheRead: 1700, cacheWrite: 100 })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a message sent while a prompt runs (delivery steering) is a Steering row in the log's prompt, once, and not when a hook drew it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-transcript-'))
  try {
    const transcript = path.join(dir, 'session.jsonl')
    const msg = (timestamp: string, id: string, data: object) =>
      JSON.stringify({ id, type: 'user.message', timestamp: `2026-01-01T00:00:${timestamp}Z`, data })
    const text = lines(
      msg('01.000', 'u0', { content: 'first', delivery: 'idle' }),
      msg('04.000', 'u1', { content: 'also check the tests', delivery: 'steering', turnId: '1' }),
      msg('05.000', 'u2', { content: 'a subagent task', delivery: 'steering', source: 'agent-x' }),
      msg('12.000', 'u3', { content: 'queued one', delivery: 'queued' }),
    )
    fs.writeFileSync(transcript, text)
    const build = () => {
      const s = new Session('s')
      const ev = (kind: Ev['kind'], t: string, more: Partial<Ev> = {}): Ev => ({ v: 1, sid: 's', kind, t: T(t), ...more })
      s.apply(ev('prompt', '01.000', { arg: 'first' }))
      s.apply(ev('stop', '08.000', { transcript }))
      s.apply(ev('prompt', '12.000', { arg: 'queued one' }))
      s.apply(ev('stop', '15.000', { transcript }))
      return s
    }
    const s = build()
    const reader = new TranscriptReader()
    reader.apply(s)
    reader.apply(s)
    const [first, second] = s.nodes.filter(n => n.kind === 'prompt') as [Node, Node]
    const steers = s.nodes.filter(n => n.name === 'Steering')
    assert.equal(steers.length, 1)
    assert.deepEqual([steers[0]?.parent, steers[0]?.arg, steers[0]?.input, steers[0]?.kind], [first.id, 'also check the tests', 'also check the tests', 'event'])
    assert.equal(s.nodes.filter(n => n.parent === second.id && n.name === 'Steering').length, 0)

    // A host whose hooks do tell of the message drew it already: it is not drawn twice.
    const hooked = new Session('s')
    const ev = (kind: Ev['kind'], t: string, more: Partial<Ev> = {}): Ev => ({ v: 1, sid: 's', kind, t: T(t), ...more })
    hooked.apply(ev('prompt', '01.000', { arg: 'first' }))
    hooked.apply(ev('prompt', '04.100', { arg: 'also check the tests' }))
    hooked.apply(ev('stop', '08.000', { transcript }))
    new TranscriptReader().apply(hooked)
    assert.equal(hooked.nodes.filter(n => n.name === 'Steering').length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
