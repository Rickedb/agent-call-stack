import { expect, test } from 'claude-code/testing'

import { settle } from './src/nodes'
import { modelOf, reportOf } from './src/stats'
import { touchOf } from './src/touch'
import { argOf, relativeTo, sequenceOf, shellKind, shellOf, shortArg, stepsOf, toolArg, toolName } from './src/names'
import { glyph } from './src/pane/theme'
import { isSteer } from './src/steer'

const PANE = {
  plugin: 'agent-call-stack',
  component: 'Pane',
  requestId: 'agent-call-stack',
  props: {
    title: 'Agent Call Stack',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

test('the waterfall lists a call and a press opens its details', async ($, on) => {
  // Nothing sits beneath the plugin: each hook here stands for the engine.
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'file one\nfile two' }))
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)
    return { value: { ok: true } } as never
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'list the files', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    const prompt = await ui.find({ type: 'Text', text: /list the files/ })
    expect(prompt).toBeDefined()

    // The tool row is a Button keyed by the call's id; find it by its words.
    const row = await ui.find({ type: 'Button', text: /\bls\b/ })
    expect(row).toBeDefined()

    // The row shows the output's size: "file one\nfile two" is 17 characters, ~5 tokens.
    expect(await ui.find({ type: 'Text', text: /^ ~5 tok $/ })).toBeDefined()

    await ui.press({ key: row?.key ?? '' })

    expect(await ui.find({ type: 'Text', text: /file two/ })).toBeDefined()
    // The details show both sizes: "command: ls" is 11 characters, ~3 tokens.
    expect(await ui.find({ type: 'Text', text: /input ~3 tok · output ~5 tok/ })).toBeDefined()

    // The icon on the output's corner copies the whole output.
    await ui.press({ key: `copy:${row?.key?.replace('open:', '')}:output` })
    expect(copied.at(-1)).toBe('file one\nfile two')

    // The selection is the session's: close it so the next surface starts clean.
    await ui.press({ key: 'close' })
    expect(await ui.find({ type: 'Text', text: /file two/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('the same calls draw as a tree and as a waterfall', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'two calls', turnId: 't2' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  // A row's time is what the call took, never a start offset or a percent: in the waterfall and the tree.
  const times = async () => (await ui.findAll({ type: 'Text', text: /^ \d+ms $/ })).length
  expect(await times()).toBeGreaterThan(0)
  expect(await ui.find({ type: 'Text', text: /\+\d+ms|\d+%/ })).toBeUndefined()

  await ui.press({ key: 'view-tree' })
  expect(await times()).toBeGreaterThan(0)
  expect(await ui.find({ type: 'Text', text: /\+\d+ms|\d+%/ })).toBeUndefined()

  await ui.press({ key: 'view-waterfall' })
  expect(await ui.find({ type: 'Text', text: /\+\d+ms/ })).toBeUndefined()
  await ui.unmount()
})

test('two prompts draw one after the other, with no paging', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'first ask', turnId: 'p1' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.turn.complete({ turnId: 'p1', reason: 'answer', answer: 'done' } as never)
  await $.turn.start({ text: 'second ask', turnId: 'p2' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect(await ui.find({ type: 'Text', text: /first ask/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /second ask/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'prev' })).toBeUndefined()

  // The newest prompt is on top.
  const opens = (await ui.findAll({ type: 'Button' })).map(b => b.key).filter(k => k?.startsWith('open:'))
  expect(opens).toEqual(['open:p2', 'open:p1'])

  // The first prompt folded when the second came: its call is hidden, and says so.
  expect(await ui.find({ type: 'Button', text: /\bls\b/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /\+1/ })).toBeDefined()

  // The person can open it again.
  await ui.press({ key: 'fold:p1' })
  expect(await ui.find({ type: 'Button', text: /\bls\b/ })).toBeDefined()
  await ui.unmount()
})

test('a message sent while a prompt runs is a Steering row inside it, and one sent after the prompt ended is a new prompt', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'first ask', turnId: 'p1' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.turn.start({ text: 'also check the tests', turnId: 'p2' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // One prompt, with the steering message inside it.
  const opens = (await ui.findAll({ type: 'Button' })).map(b => b.key).filter(k => k?.startsWith('open:'))
  expect(opens).toContain('open:p1')
  expect(opens).toContain('open:s:p2')
  expect(opens).not.toContain('open:p2')
  expect(await ui.find({ type: 'Text', text: /Steering/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /also check the tests/ })).toBeDefined()
  await ui.unmount()

  // Once it has ended, the next message is a prompt of its own.
  await $.turn.complete({ turnId: 'p1', reason: 'answer', answer: 'done' } as never)
  await $.turn.start({ text: 'a new ask', turnId: 'p3' })
  const ui2 = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const opens2 = (await ui2.findAll({ type: 'Button' })).map(b => b.key).filter(k => k?.startsWith('open:'))
  expect(opens2).toEqual(['open:p3', 'open:p1'])
  await ui2.unmount()
})

test('a prompt typed over a running turn with a plain Enter is a steer; any other prompt is not', () => {
  const typed = { text: 'also check the tests', turnId: 't1', wait: false, origin: { kind: 'composer' } }
  expect(isSteer(typed)).toBe(true)
  expect(isSteer({ ...typed, origin: { kind: 'bridge' } })).toBe(true)
  // Asked to wait its turn, typed while idle, blank, a command, hidden, or not the person's: a prompt of its own.
  expect(isSteer({ ...typed, wait: true })).toBe(false)
  expect(isSteer({ ...typed, turnId: undefined })).toBe(false)
  expect(isSteer({ ...typed, text: '  ' })).toBe(false)
  expect(isSteer({ ...typed, command: { name: 'x', args: '' } })).toBe(false)
  expect(isSteer({ ...typed, isMeta: true })).toBe(false)
  expect(isSteer({ ...typed, origin: { kind: 'task-notification' } })).toBe(false)
  expect(isSteer({ ...typed, origin: { kind: 'plugin' } })).toBe(false)
})

test('a long result is cut in the state and kept whole in a file', async ($, on) => {
  const written: Record<string, string> = {}
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('env.get', () => ({ value: '/home/test' }))
  on('fs.write', (_, e) => {
    written[e.path] = e.text
    return { value: null }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'x'.repeat(50000) }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'big', turnId: 'p3' })
  await $.tool.call({ tool: 'Bash', command: 'cat big' })

  const paths = Object.keys(written)
  expect(paths.length).toBe(1)
  expect(paths[0]).toMatch(/^\/home\/test\/\.claude\/agent-call-stack\/.*\.output\.txt$/)
  expect(written[paths[0] ?? '']?.length).toBe(50000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const row = await ui.find({ type: 'Button', text: /\bcat\b/ })
  await ui.press({ key: row?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /first 8,000 of 50,000 characters/ })).toBeDefined()
  // A copy icon on the corner of each text; the file path stays a text button.
  expect((await ui.findAll({ type: 'Button', text: /⧉/ })).length).toBe(2)
  expect(await ui.find({ type: 'Button', text: /Copy file path/ })).toBeDefined()
  await ui.unmount()
})

test('the chat before the mod loaded is read back from history', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'what is here', toolUses: [] },
      {
        role: 'assistant',
        text: 'Two files.',
        toolUses: [
          { tool_use_id: 'u1', tool: 'Bash', input: { command: 'ls' }, text: 'a\nb' },
          { tool_use_id: 'u2', tool: 'Read', input: { file_path: '/x' }, text: 'nope', isError: true },
        ],
      },
      { role: 'user', text: '<system-reminder>noise</system-reminder>', toolUses: [] },
    ],
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /what is here/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /\bls\b/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /Read/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Earlier in this chat/ })).toBeDefined()
  // The reminder alone is no prompt.
  expect((await ui.findAll({ type: 'Text', text: /noise/ })).length).toBe(0)
  await ui.unmount()
})

test('a live prompt folds the history before it, and sits above it', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'what is here', toolUses: [] },
      {
        role: 'assistant',
        text: 'Two files.',
        toolUses: [{ tool_use_id: 'u1', tool: 'Bash', input: { command: 'ls' }, text: 'a\nb' }],
      },
    ],
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui0 = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Alone, the history's one prompt is the latest, so it is open.
  expect(await ui0.find({ type: 'Button', text: /\bls\b/ })).toBeDefined()
  await ui0.unmount()

  await $.turn.start({ text: 'now this', turnId: 'live1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: /\bls\b/ })).toBeUndefined()
  const opens = (await ui.findAll({ type: 'Button' })).map(b => b.key).filter(k => k?.startsWith('open:'))
  expect(opens[0]).toBe('open:live1')
  expect(opens.length).toBe(2)
  await ui.unmount()
})

// Rows set in the state with fixed times, so that what is drawn does not depend on the clock:
// a prompt; a call before it; a subagent whose three calls are two overlapping, then one alone.
const injected = (): Record<string, [string, unknown]> => {
  const row = (id: string, parent: string | undefined, kind: string, name: string, start: number, end: number) => ({
    id, ...(parent ? { parent } : {}), kind, name, arg: '', status: 'ok', start, end,
  })
  return {
    filled: ['filled-1', true],
    root: ['root-1', 'p1'],
    mode: ['mode-2', 'tree'],
    isClosed: ['isClosed-1', false],
    selected: ['selected-1', ''],
    folded: ['folded-1', []],
    shown: ['shown-1', []],
    shut: ['shut-1', []],
    nodes: [
      'nodes-5',
      [
        row('p1', undefined, 'prompt', 'Prompt', 1000, 3000),
        row('before', 'p1', 'tool', 'Before', 1050, 1090),
        row('a:ag', 'p1', 'agent', 'Explore', 1100, 2900),
        row('g1', 'a:ag', 'tool', 'Grep', 1200, 1800),
        row('g2', 'a:ag', 'tool', 'Read', 1300, 1900),
        row('g3', 'a:ag', 'tool', 'Bash', 2000, 2500),
      ],
    ],
  }
}

test('the nesting is clear in the tree, and nothing is marked as parallel', async ($, on) => {
  const held = injected()
  on('state.get', (_, e) => {
    const one = held[String(e.key)]
    return one ? { value: { value: { shape: one[0], value: one[1] }, version: 1 } } : { value: null }
  })

  for (const mode of ['tree', 'waterfall'] as const) {
    held.mode = ['mode-2', mode]
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    // Overlapping calls (Grep and Read) say nothing of it: timing alone cannot tell parallel from coincidence.
    expect((await ui.findAll({ type: 'Text', text: /∥|╞|╘|║/ })).length).toBe(0)
    // Every branch has the plain connector; the last of its level an elbow.
    expect((await ui.findAll({ type: 'Text', text: /^├─$/ })).length).toBe(3) // Before, Grep, Read
    expect((await ui.findAll({ type: 'Text', text: /^└─$/ })).length).toBe(2) // Explore, Bash

    // One line a call, in the waterfall too: the bar is on the row, not under it, so
    // the tree's guide lines are not broken, and nothing is drawn that can wrap.
    for (const id of ['before', 'a:ag', 'g1', 'g2', 'g3']) {
      const rowBox = await ui.find({ type: 'Box', key: `row:${id}` })
      expect(rowBox?.children?.length).toBe(1)
    }

    await ui.unmount()
  }
})

test('a narrow pane keeps the bar, and gives up the slowest label', async ($, on) => {
  const held = injected()
  held.mode = ['mode-2', 'waterfall']
  on('state.get', (_, e) => {
    const one = held[String(e.key)]
    return one ? { value: { value: { shape: one[0], value: one[1] }, version: 1 } } : { value: null }
  })

  for (const [cols, barW, isWide] of [[80, 20, true], [48, 12, false], [30, 8, false]] as const) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: cols }, surface: 'desktop' })
    // The bar column is there at every width, scaled to it: a quarter, at least 8 cells.
    const tracks = (await ui.findAll({ type: 'Box' })).filter(
      b => b.props?.backgroundColor === 'subtle' && b.props?.width === barW,
    )
    expect(tracks.length).toBe(6) // one per row: the prompt, the agent and its calls
    // A wide pane also says which call was slowest; the time is the call's own at every width.
    expect((await ui.findAll({ type: 'Text', text: /\+\d+ms/ })).length).toBe(0)
    expect((await ui.findAll({ type: 'Text', text: /slowest/ })).length > 0).toBe(isWide)
    // Always one line a call.
    expect((await ui.find({ type: 'Box', key: 'row:g1' }))?.children?.length).toBe(1)
    await ui.unmount()
  }
})

test('a closed pane leaves a button to open it again', async ($, on) => {
  let opened = 0
  on('ui.open', () => {
    opened += 1
    return { value: { isPlaced: true } }
  })
  // What the close hook left behind: the pane is closed.
  const held: Record<string, [string, unknown]> = {
    isClosed: ['isClosed-1', true],
    nodes: ['nodes-5', []],
    filled: ['filled-1', true],
  }
  on('state.get', (_, e) => {
    const one = held[String(e.key)]
    return one
      ? { value: { value: { shape: one[0], value: one[1] }, version: 1 } }
      : { value: null }
  })

  const band = {
    plugin: 'agent-call-stack',
    component: 'AbovePrompt',
    requestId: 'band',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, scroll: { offset: 0, bodyRows: 4 }, view: {} },
  } as const

  const ui = await $.ui.mount({ ...band, surface: 'desktop' } as never)
  expect(await ui.find({ type: 'Button', key: 'open-call-stack' })).toBeDefined()
  expect(opened).toBe(0)
  await ui.unmount()
})

test('an empty session says so', async ($, on) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('No calls yet')
  await ui.unmount()
})

test('a finished prompt ends with its summary, a running one has none', async ($, on) => {
  const held = injected()
  const nodes = (held.nodes as [string, any[]])[1]
  // Sizes in characters: a read of 4000 characters is about a thousand tokens.
  Object.assign(nodes.find(n => n.id === 'g1'), { input: 'x'.repeat(40), inputLen: 40, outputLen: 4000 })
  Object.assign(nodes.find(n => n.id === 'g3'), { status: 'err' })
  on('state.get', (_, e) => {
    const one = held[String(e.key)]
    return one ? { value: { value: { shape: one[0], value: one[1] }, version: 1 } } : { value: null }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Summary/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /4 tool calls · 1 failed/ })).toBeDefined()
  // The calls by tool (the subagent is counted apart): Before, Grep, Read and Bash once each.
  for (const name of ['Before', 'Grep', 'Read', 'Bash']) {
    expect(await ui.find({ type: 'Text', text: new RegExp(`^${name}\\s+1 `) })).toBeDefined()
  }
  expect(await ui.find({ type: 'Text', text: /Heaviest\s+Grep\s+~1\.0k tok/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /in ~10 tok · out ~1\.0k tok · total ~1\.0k tok \(estimated\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 subagent · Explore · longest Explore 1\.8s/ })).toBeDefined()
  await ui.unmount()

  // While the prompt runs there is none.
  Object.assign(nodes.find(n => n.id === 'p1'), { status: 'run', end: undefined })
  const ui2 = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui2.find({ type: 'Text', text: /Summary/ })).toBeUndefined()
  await ui2.unmount()
})

test('the summary counts calls by tool, tokens, time in calls, and skips history', () => {
  const n = (id: string, kind: 'tool' | 'agent', name: string, start: number, end: number, over = {}) =>
    ({ id, parent: 'p', kind, name, arg: '', status: 'ok' as const, start, end, ...over })
  const top = { id: 'p', kind: 'prompt' as const, name: 'Prompt', arg: '', status: 'ok' as const, start: 0, end: 10_000, inputLen: 40, outputLen: 80 }
  const below = [
    n('a', 'tool', 'Read', 0, 1000, { inputLen: 20, outputLen: 400 }),
    n('b', 'tool', 'Read', 500, 3000, { inputLen: 20, outputLen: 1200 }),
    n('c', 'tool', 'Bash', 5000, 6000, { status: 'err' as const }),
    n('d', 'agent', 'Explore', 6000, 9000),
  ]
  const r = reportOf(top, below, 20_000)!
  expect(r.calls).toBe(3)
  expect(r.failed).toBe(1)
  expect(r.kinds.map(k => [k.name, k.count])).toEqual([['Read', 2], ['Bash', 1]])
  expect(r.avg).toBe((1000 + 2500 + 1000) / 3)
  expect(r.slowest?.id).toBe('b')
  expect(r.heaviest?.id).toBe('b')
  expect(r.input).toBe(10 + 5 + 5)
  expect(r.output).toBe(20 + 100 + 300)
  // 0-3000 (the two reads overlap), 5000-6000, and the subagent's 6000-9000.
  expect(r.busy).toBe(3000 + 1000 + 3000)
  expect(r.agents.count).toBe(1)
  expect(reportOf({ ...top, status: 'run' as const }, below, 20_000)).toBeUndefined()
  expect(reportOf({ ...top, hist: true as const }, below, 20_000)).toBeUndefined()
  expect(reportOf(top, [], 20_000)).toBeUndefined()
})

test('the summary says which skills were loaded and which kinds of subagent ran', () => {
  const n = (id: string, kind: 'tool' | 'agent', name: string, arg: string, over = {}) =>
    ({ id, parent: 'p', kind, name, arg, status: 'ok' as const, start: 0, end: 1000, ...over })
  const top = { id: 'p', kind: 'prompt' as const, name: 'Prompt', arg: '', status: 'ok' as const, start: 0, end: 10_000 }
  const r = reportOf(top, [
    n('s1', 'tool', 'Skill', 'frontend-design'),
    n('s2', 'tool', 'Skill', 'frontend-design'),
    n('s3', 'tool', 'Skill', 'simplify', { status: 'err' as const }),
    n('s4', 'tool', 'Skill', ''),
    n('a1', 'agent', 'Explore', ''),
    n('a2', 'agent', 'Explore', ''),
    n('a3', 'agent', 'Plan', '', { status: 'err' as const }),
  ], 20_000)!
  expect(r.skills).toEqual([{ name: 'frontend-design', count: 2, failed: 0 }, { name: 'simplify', count: 1, failed: 1 }])
  expect(r.agents.types).toEqual([{ name: 'Explore', count: 2, failed: 0 }, { name: 'Plan', count: 1, failed: 1 }])
})
test('a prompt and its subagent show the model they ran on', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5-20260101', agentId: 'ag1' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('turn.complete', (_, e) => ({ text: e.answer ?? '', usage: { model: 'claude-opus-5-5' } as never }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'ask', turnId: 'tm' })
  // The step names the model while the prompt still runs.
  const stream = $.turn.step({ turnId: 'tm', index: 0, model: 'claude-opus-5-5' } as never)
  for await (const _ of stream) void _
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^ opus-5-5$/ })).toBeDefined()
  await ui.unmount()

  await $.agent.spawn({ prompt: 'look', description: 'look around', subagentType: 'Explore' } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  const usage = { model: 'claude-opus-5-5', input_tokens: 800, output_tokens: 520, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 }
  await $.turn.complete({ turnId: 'tm', reason: 'answer', answer: 'done', usage } as never)

  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The date a model id carries is dropped.
  expect(await ui.find({ type: 'Text', text: /^ haiku-5-5$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ opus-5-5$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Models\s+opus-5-5 \(prompt\) · haiku-5-5 \(1 subagent\)/ })).toBeDefined()
  // What the API reported replaces the estimate in the summary; the estimate stays for the calls' text.
  expect(await ui.find({ type: 'Text', text: /Tokens\s+in 4\.8k tok · out 520 tok · total 5\.3k tok \(reported\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Cache\s+83% of input from cache · 4\.0k tok read · 0 tok written/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Call text\s+in ~\d+ tok · out ~\d+ tok \(estimated/ })).toBeDefined()
  // The prompt's details give its own reported usage.
  await ui.press({ key: 'open:tm' })
  expect(await ui.find({ type: 'Text', text: /reported in 4\.8k tok \(4\.0k tok cached\) · out 520 tok · subagents not included/ })).toBeDefined()
  await ui.unmount()
})

test('a tool call is called by the model of the loop it ran in', () => {
  const row = (id: string, parent: string | undefined, kind: 'prompt' | 'agent' | 'tool', model?: string) =>
    ({ id, parent, kind, name: id, arg: '', status: 'ok' as const, start: 0, end: 1, ...(model ? { model } : {}) })
  const list = [row('p', undefined, 'prompt', 'claude-opus-5-5'), row('a', 'p', 'agent', 'claude-haiku-5-5'), row('t1', 'a', 'tool'), row('t2', 'p', 'tool')]
  expect(modelOf(list, list[2]!)).toBe('claude-haiku-5-5')
  expect(modelOf(list, list[3]!)).toBe('claude-opus-5-5')
  expect(modelOf(list, list[1]!)).toBe('claude-haiku-5-5')
  expect(modelOf([row('x', undefined, 'tool')], row('x', undefined, 'tool'))).toBeUndefined()
})

test('the summary copies as markdown', async ($, on) => {
  const held = injected()
  const nodes = (held.nodes as [string, any[]])[1]
  Object.assign(nodes.find(n => n.id === 'g1'), { name: 'Bash', arg: 'echo a | b `x`', outputLen: 4000 })
  Object.assign(nodes.find(n => n.id === 'g3'), { status: 'err' })
  on('state.get', (_, e) => {
    const one = held[String(e.key)]
    return one ? { value: { value: { shape: one[0], value: one[1] }, version: 1 } } : { value: null }
  })
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)
    return { value: { ok: true } } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'copy-summary:p1' })
  expect(copied.length).toBe(1)
  const md = copied[0] ?? ''
  expect(md).toMatch(/^## Prompt 1 summary\n/)
  expect(md).toMatch(/- \*\*Tool calls:\*\* 4 \(1 failed\) · took 2\.0s/)
  expect(md).toMatch(/- \*\*Subagents:\*\* 1 · Explore · longest Explore 1\.8s/)
  // The table has a row a tool, and nothing in a name or argument breaks it.
  expect(md).toMatch(/\| Tool \| Calls \| Avg \| Total \| Tokens \(est\.\) \|\n\| --- \| ---: \| ---: \| ---: \| ---: \|\n/)
  expect(md).toMatch(/\| Bash \(1 failed\) \| 2 \|/)
  expect(md).toMatch(/\*\*Heaviest call:\*\* Bash `echo a \| b 'x'` ~1\.0k tok/)
  await ui.unmount()
})

test('the waterfall marks only a failure; the tree marks every status', async ($, on) => {
  const held = injected()
  const nodes = (held.nodes as [string, any[]])[1]
  Object.assign(nodes.find(n => n.id === 'g3'), { status: 'err' })
  Object.assign(nodes.find(n => n.id === 'g2'), { status: 'run', end: undefined })
  on('state.get', (_, e) => {
    const one = held[String(e.key)]
    return one ? { value: { value: { shape: one[0], value: one[1] }, version: 1 } } : { value: null }
  })

  // The bar's color says done and running; only the failure has a glyph, after its name.
  held.mode = ['mode-2', 'waterfall']
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.findAll({ type: 'Text', text: /^[✓●] $/ })).length).toBe(0)
  expect((await ui.findAll({ type: 'Text', text: /^ ✗$/ })).length).toBe(1)
  await ui.unmount()

  held.mode = ['mode-2', 'tree']
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.findAll({ type: 'Text', text: /^✓ $/ })).length).toBe(4)
  expect((await ui.findAll({ type: 'Text', text: /^● $/ })).length).toBe(1)
  expect((await ui.findAll({ type: 'Text', text: /^✗ $/ })).length).toBe(1)
  await ui.unmount()
})

test('the summary collapses to its header, and opens again', async ($, on) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('turn.complete', (_, e) => ({ text: e.answer ?? '' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'ask', turnId: 'tc' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.turn.complete({ turnId: 'tc', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const body = () => ui.find({ type: 'Text', text: /^Tokens/ })
  expect(await body()).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▾ Summary/ })).toBeDefined()

  await ui.press({ key: 'shut:tc' })
  expect(await body()).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /▸ Summary/ })).toBeDefined()
  // The header keeps the copy button, so a collapsed summary can still be copied.
  expect(await ui.find({ type: 'Button', text: /^Copy$/ })).toBeDefined()

  await ui.press({ key: 'shut:tc' })
  expect(await body()).toBeDefined()
  await ui.unmount()
})

const quiet = (on: (...a: any[]) => unknown) => {
  on('command.register', () => ({ value: { command: 'call-stack' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: null }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer ?? '' }))
  // The classic hooks the engine raises beneath the mod.
  for (const name of ['classic.StopFailure', 'classic.PostCompact', 'classic.PostToolUse', 'classic.PostToolUseFailure', 'classic.PermissionDenied', 'classic.Stop', 'classic.SubagentStop']) {
    on(name, () => ({}))
  }
}

test('a prompt that did not end in an answer says why, and the summary lists every error', async ($, on) => {
  quiet(on)
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'max_tokens', usage: null } as never
  })
  on('tool.call', () => ({ isError: true, result: 'x', text: 'npm ERR! missing script: build\nmore' }) as never)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'build it', turnId: 'er' })
  // The model's reply was cut off.
  for await (const _ of $.turn.step({ turnId: 'er', index: 0, model: 'claude-opus-5-5' } as never)) void _
  await $.tool.call({ tool: 'Bash', command: 'npm run build' })
  // The API said no, and the turn ended.
  await $.classic.StopFailure({ error: 'rate_limit', error_details: 'try again later' } as never)
  await $.turn.complete({ turnId: 'er', reason: 'error', answer: '' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The row of the prompt keeps its own words (a tag with why is cut short, or left off, to leave them room); the summary
  // and the details below give the whole of why.
  expect(await ui.find({ type: 'Text', text: /build it/ })).toBeDefined()
  // The cut-off reply is a row of its own, a failed one.
  expect(await ui.find({ type: 'Button', text: /Error.*the reply hit the output limit/ })).toBeDefined()
  // The summary lists each: the call with the first line of its error, and the prompt with its reason.
  expect(await ui.find({ type: 'Text', text: /Error\s+Bash npm run build — npm ERR! missing script: build/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Error\s+the prompt — rate limited: try again later/ })).toBeDefined()
  await ui.press({ key: 'open:er' })
  expect(await ui.find({ type: 'Text', text: /why: rate limited: try again later/ })).toBeDefined()
  await ui.unmount()
})

test('an interrupted prompt and a refused one say so', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'first', turnId: 'i1' })
  await $.turn.complete({ turnId: 'i1', reason: 'aborted', isAborted: true, answer: '' } as never)
  await $.turn.start({ text: 'second', turnId: 'i2' })
  await $.turn.complete({
    turnId: 'i2',
    reason: 'refusal',
    answer: '',
    refusal: { category: 'cyber', explanation: 'not something I can help with' },
  } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^ interrupted$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ refused \(cyber\)/ })).toBeDefined()
  await ui.unmount()
})

test('a compaction is a row under the prompt, with what it kept and the summary it left', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('session.compact', () => ({
    messages: [{ role: 'user', text: 'summary', toolUses: [] }],
    tokensBefore: 180_000,
    tokensAfter: 12_000,
    usage: { input_tokens: 90_000, output_tokens: 3_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'long work', turnId: 'cp' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  const msg = (text: string) => ({ role: 'user', text, toolUses: [] }) as never
  await $.session.compact({ trigger: 'auto', instructions: 'keep the plan', messages: [msg('a'), msg('b'), msg('c')] } as never)
  await $.classic.PostCompact({ trigger: 'auto', compact_summary: 'The user asked for long work.' } as never)
  await $.turn.complete({ turnId: 'cp', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: /Compact.*auto · 180k → 12k tok/ })).toBeDefined()
  // The summary adds it up.
  expect(await ui.find({ type: 'Text', text: /Compacts\s+1 \(1 auto\) · 180k → 12k tok · 168k tok saved/ })).toBeDefined()
  // It is no tool call.
  expect(await ui.find({ type: 'Text', text: /1 tool calls/ })).toBeDefined()

  const row = await ui.find({ type: 'Button', text: /Compact/ })
  await ui.press({ key: row?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /auto · 180k → 12k tok \(−93%\) · 3 → 1 messages · summarizer in 90k tok · out 3\.0k tok \(reported\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^INSTRUCTIONS/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /keep the plan/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^SUMMARY/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /The user asked for long work\./ })).toBeDefined()
  await ui.unmount()
})

test('a precomputed compaction is not a row', async ($, on) => {
  quiet(on)
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'a', toolUses: [] }], tokensBefore: 10, tokensAfter: 5 }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'ask', turnId: 'pc' })
  await $.session.compact({ trigger: 'precompute', messages: [{ role: 'user', text: 'a', toolUses: [] }] } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: /Compact/ })).toBeUndefined()
  await ui.unmount()
})

test('a call the engine asks about, with nobody to answer, is not allowed', async ($, on) => {
  quiet(on)
  on('tool.check', () => ({ decision: 'ask', reason: 'Bash needs approval', rule: 'Bash(npm:*)' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'ask', turnId: 'pm' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await $.turn.complete({ turnId: 'pm', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^ not allowed$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Approvals\s+0 allowed · 1 asked you · 1 not allowed/ })).toBeDefined()
  const row = await ui.find({ type: 'Button', text: /\bnpm\b/ })
  await ui.press({ key: row?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /permission asked you, not allowed · rule Bash\(npm:\*\) · Bash needs approval/ })).toBeDefined()
  await ui.unmount()
})

test('an allowed ask is drawn from when the tool ran, and says how long it waited', () => {
  const was = { id: 't', kind: 'tool' as const, name: 'Bash', arg: '', status: 'run' as const, start: 1000, perm: { decision: 'ask' as const, ran: 150 } }
  // Asked at 1000, answered, the tool ran 150ms and ended at 6150: it waited 5s.
  expect(settle(was, false, 6150)).toEqual({ start: 6000, perm: { decision: 'ask', ran: 150, waited: 5000 } })
  // A run longer than the whole call (clocks differ) never moves the start back.
  expect(settle(was, false, 1100)).toEqual({ start: 1000, perm: { decision: 'ask', ran: 150, waited: 0 } })
  // An ask that failed without the tool running was not allowed.
  expect(settle({ ...was, perm: { decision: 'ask' as const } }, true, 2000)).toEqual({ perm: { decision: 'ask', refused: true } })
  // A call that was not asked is left as it is.
  expect(settle({ ...was, perm: { decision: 'allow' as const } }, false, 2000)).toEqual({})
  expect(settle(undefined, false, 2000)).toEqual({})
})

test('a call the engine denies is tagged denied', async ($, on) => {
  quiet(on)
  on('tool.check', () => ({ decision: 'deny', reason: 'no pushing', rule: 'Bash(git push:*)' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'push', turnId: 'pd' })
  await $.tool.call({ tool: 'Bash', command: 'git push' })
  await $.turn.complete({ turnId: 'pd', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^ denied$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Error\s+Bash git push — / })).toBeDefined()
  await ui.unmount()
})

test('the summary lists errors, compactions and approvals from the rows', () => {
  const top = { id: 'p', kind: 'prompt' as const, name: 'Prompt', arg: '', status: 'err' as const, start: 0, end: 10_000, why: 'interrupted' }
  const row = (id: string, kind: 'tool' | 'event', name: string, over = {}) =>
    ({ id, parent: 'p', kind, name, arg: '', status: 'ok' as const, start: 100, end: 200, ...over })
  const below = [
    row('a', 'tool', 'Bash', { perm: { decision: 'allow' } }),
    row('b', 'tool', 'Bash', { perm: { decision: 'ask', waited: 4000 } }),
    row('c', 'tool', 'Edit', { status: 'err', output: 'no such file\nat line 3', perm: { decision: 'ask', refused: true } }),
    row('d', 'tool', 'Bash', { status: 'err', perm: { decision: 'deny', rule: 'Bash(rm:*)', reason: 'nope' } }),
    row('e', 'event', 'Compact', { compact: { trigger: 'manual', before: 100_000, after: 20_000 }, start: 500, end: 2500 }),
    row('f', 'event', 'Compact', { compact: { trigger: 'auto', before: 90_000, after: 30_000 }, start: 3000, end: 3500 }),
    row('g', 'event', 'Compact', { compact: { trigger: 'auto', skipped: 'a hook said no' } }),
  ]
  const r = reportOf(top, below, 20_000)!
  // Events are no tool calls.
  expect(r.calls).toBe(4)
  expect(r.errors.map(f => [f.node.id, f.why])).toEqual([
    ['p', 'interrupted'],
    ['c', 'not allowed'],
    ['d', 'denied by Bash(rm:*): nope'],
  ])
  expect(r.perms).toEqual({ allowed: 1, asked: 2, denied: 2, waited: 4000 })
  expect(r.compacts).toMatchObject({ count: 2, manual: 1, auto: 1, saved: 140_000, before: 100_000, after: 30_000, ms: 2500 })
  // A prompt that only failed still has a summary.
  expect(reportOf(top, [], 20_000)?.errors).toHaveLength(1)
  expect(reportOf({ ...top, why: undefined, status: 'ok' as const }, [], 20_000)).toBeUndefined()
})

test('a prompt and a subagent say where their transcript is kept, and it copies', async ($, on) => {
  quiet(on)
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'ag1' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)
    return { value: { ok: true } } as never
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'ask', turnId: 'tp' })
  await $.agent.spawn({ prompt: 'look', description: 'look around', subagentType: 'Explore' } as never)
  await $.classic.SubagentStop({ agent_id: 'ag1', agent_type: 'Explore', agent_transcript_path: '/t/agent-ag1.jsonl' } as never)
  await $.classic.Stop({ transcript_path: '/t/session.jsonl' } as never)
  await $.turn.complete({ turnId: 'tp', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open:tp' })
  expect(await ui.find({ type: 'Text', text: /transcript \/t\/session\.jsonl/ })).toBeDefined()
  await ui.press({ key: 'copy-transcript:tp' })
  expect(copied.at(-1)).toBe('/t/session.jsonl')
  await ui.press({ key: 'close' })

  await ui.press({ key: 'open:a:ag1' })
  expect(await ui.find({ type: 'Text', text: /transcript \/t\/agent-ag1\.jsonl/ })).toBeDefined()
  await ui.unmount()
})

test('what a call touched is read from its arguments, whatever the tool is called', () => {
  // Claude Code's tools.
  expect(touchOf('Read', { file_path: '/p/a.ts' })).toEqual({ op: 'read', paths: ['/p/a.ts'] })
  expect(touchOf('Edit', { file_path: '/p/a.ts', old_string: 'x', new_string: 'y' })).toEqual({
    op: 'edit',
    paths: ['/p/a.ts'],
    changes: [{ path: '/p/a.ts', added: 1, removed: 1 }],
  })
  expect(touchOf('Write', { file_path: '/p/new.ts', content: 'x' })?.op).toBe('write')
  expect(touchOf('NotebookEdit', { notebook_path: '/p/n.ipynb' })?.op).toBe('edit')
  expect(touchOf('Bash', { command: 'npm test' })).toEqual({ op: 'run', paths: [], what: 'npm test' })
  expect(touchOf('Grep', { pattern: 'login', path: '/p/src' })).toEqual({ op: 'search', paths: ['/p/src'], what: 'login' })
  expect(touchOf('Glob', { pattern: '**/*.ts' })).toEqual({ op: 'search', paths: [], what: '**/*.ts' })
  expect(touchOf('WebFetch', { url: 'https://x.dev/a', prompt: 'summarize' })).toEqual({ op: 'web', paths: [], what: 'https://x.dev/a', links: ['https://x.dev/a'] })
  expect(touchOf('WebSearch', { query: 'tsc noEmit' })?.op).toBe('web')
  // Copilot's, which name and shape them differently.
  expect(touchOf('read_file', { filePath: '/p/a.ts', startLine: 1 })).toEqual({ op: 'read', paths: ['/p/a.ts'] })
  expect(touchOf('replace_string_in_file', { filePath: '/p/a.ts' })?.op).toBe('edit')
  expect(touchOf('create_file', { filePath: '/p/b.ts' })?.op).toBe('write')
  expect(touchOf('run_in_terminal', { command: 'ls', explanation: 'x' })?.op).toBe('run')
  expect(touchOf('semantic_search', { query: 'where is login' })).toEqual({ op: 'search', paths: [], what: 'where is login' })
  expect(touchOf('list_dir', { path: '/p' })).toEqual({ op: 'search', paths: ['/p'], what: '' })
  expect(touchOf('fetch_webpage', { urls: ['https://a.dev', 'https://b.dev'], query: 'q' })?.op).toBe('web')
  // Files nested in a list, and a file:// address.
  expect(
    touchOf('multi_replace_string_in_file', { replacements: [{ filePath: '/p/a.ts', oldString: 'x' }, { filePath: '/p/b.ts' }, { filePath: '/p/a.ts' }] })?.paths,
  ).toEqual(['/p/a.ts', '/p/b.ts'])
  expect(touchOf('get_errors', { filePaths: ['file:///p/a.ts'] })).toEqual({ op: 'other', paths: ['/p/a.ts'] })
  // Nothing touched: no files, no command.
  expect(touchOf('TodoWrite', { todos: [{ content: 'x' }] })).toBeUndefined()
  expect(touchOf('Read', { file_path: 'a\nb' })).toBeUndefined()
})

test('the lines a call added and took out are read from its arguments', () => {
  const changes = (tool: string, args: Record<string, unknown>) => touchOf(tool, args)?.changes
  // An edit counts the lines that differ: what the two texts share at the start and the end is left out.
  expect(changes('Edit', { file_path: '/p/a.ts', old_string: 'a\nb\nc', new_string: 'a\nB\nB2\nc' })).toEqual([
    { path: '/p/a.ts', added: 2, removed: 1 },
  ])
  // A deletion, and an edit that changes nothing.
  expect(changes('Edit', { file_path: '/p/a.ts', old_string: 'a\nb\n', new_string: '' })).toEqual([{ path: '/p/a.ts', added: 0, removed: 2 }])
  expect(changes('Edit', { file_path: '/p/a.ts', old_string: 'x', new_string: 'x' })).toBeUndefined()
  // A list of edits to one file.
  expect(
    changes('MultiEdit', { file_path: '/p/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: '', new_string: 'x\ny' }] }),
  ).toEqual([{ path: '/p/a.ts', added: 3, removed: 1 }])
  // A text written whole counts as added: the call does not say what was there.
  expect(changes('Write', { file_path: '/p/n.ts', content: 'a\nb\nc\n' })).toEqual([{ path: '/p/n.ts', added: 3, removed: 0 }])
  // Copilot's tools: a replacement per file, a created file, code inserted between "existing code" marks.
  expect(
    changes('multi_replace_string_in_file', {
      replacements: [
        { filePath: '/p/a.ts', oldString: 'x', newString: 'y\nz' },
        { filePath: '/p/b.ts', oldString: 'q\nr', newString: '' },
        { filePath: '/p/a.ts', oldString: 'm', newString: 'n' },
      ],
    }),
  ).toEqual([
    { path: '/p/a.ts', added: 3, removed: 2 },
    { path: '/p/b.ts', added: 0, removed: 2 },
  ])
  expect(changes('create_file', { filePath: '/p/b.ts', content: 'one\ntwo' })).toEqual([{ path: '/p/b.ts', added: 2, removed: 0 }])
  expect(
    changes('insert_edit_into_file', { filePath: '/p/a.ts', code: '// ...existing code...\nconst x = 1\n// ...existing code...' }),
  ).toEqual([{ path: '/p/a.ts', added: 1, removed: 0 }])
  // A patch names its files itself.
  const patch = touchOf('apply_patch', {
    input: '*** Begin Patch\n*** Update File: /p/a.ts\n@@\n keep\n-old\n+new\n+more\n*** Add File: /p/c.ts\n+hello\n*** End Patch',
  })
  expect(patch?.paths).toEqual(['/p/a.ts', '/p/c.ts'])
  expect(patch?.changes).toEqual([
    { path: '/p/a.ts', added: 2, removed: 1 },
    { path: '/p/c.ts', added: 1, removed: 0 },
  ])
  // A read has no lines to count.
  expect(touchOf('Read', { file_path: '/p/a.ts' })?.changes).toBeUndefined()
})

test('a shell call is named by the program it runs, without the cd that only moves to a folder', () => {
  expect(shellOf('cd /a/b && npm test')).toEqual({ program: 'npm', rest: 'test' })
  expect(shellOf('cd "/a b" && git status; echo done')).toEqual({ program: 'git', rest: 'status; echo done' })
  expect(shellOf('cd /a && cd b && ./scripts/run.sh --fast')).toEqual({ program: 'run.sh', rest: '--fast' })
  expect(shellOf('FOO=1 BAR="x y" node app.js')).toEqual({ program: 'node', rest: 'app.js' })
  expect(shellOf('/usr/bin/git log')).toEqual({ program: 'git', rest: 'log' })
  expect(shellOf('ls')).toEqual({ program: 'ls', rest: '' })
  // Nothing to name: the tool keeps its own.
  for (const none of ['', '# only a comment', 'if true; then cd /a; fi', 'cd /a', 'cd /a && export A=1']) expect(shellOf(none)).toBeUndefined()
  const call = (over: object) => ({ id: 't', kind: 'tool' as const, name: 'Bash', arg: 'cd /a && npm test', status: 'ok' as const, start: 0, ...over })
  const sh = call({ touch: { op: 'run', paths: [], what: 'cd /a && npm test' } })
  expect([toolName(sh), toolArg(sh)]).toEqual(['npm', 'test'])
  // A line that runs no program of its own is called by its shell.
  const odd = call({ touch: { op: 'run', paths: [], what: 'cd /a && export X=1' } })
  expect([toolName(odd), toolArg(odd)]).toEqual(['bash', 'cd /a && npm test'])
  expect(toolName(call({ name: 'PowerShell', touch: { op: 'run', paths: [], what: 'Set-Location C:\\p' } }))).toBe('pwsh')
  expect(shellKind('run_in_terminal', 'Get-ChildItem -Recurse')).toBe('pwsh')
  expect(toolName(call({ name: 'Edit', touch: { op: 'edit', paths: ['/a/b.ts'] } }))).toBe('Edit')
  // The first command that is not a common call (cd, export, Set-Location...) names the line.
  expect(shellOf('cd /a/b && sed -n 1p f | grep -E "Test"')?.program).toBe('sed')
  expect(shellOf('export A=1; cd x; npm test')?.program).toBe('npm')
  expect(shellOf('$env:FOO = "x"; Set-Location C:\\p; npm test')?.program).toBe('npm')
  // A line is pipelines joined by && || ; &, and each of commands joined by |.
  const shape = (c: string) => stepsOf(c).map(s => [s.join ?? '', ...s.stages.map(x => `${x.pipe ?? ''}${x.name}`)])
  expect(shape('cd /a && sed -n 1p f | grep -E "Test"')).toEqual([['', 'cd'], ['&&', 'sed', '|grep']])
  expect(shape('a || b; c & d')).toEqual([['', 'a'], ['||', 'b'], [';', 'c'], ['&', 'd']])
  expect(shape('echo "a && b | c" && grep x $(ls | wc)')).toEqual([['', 'echo'], ['&&', 'grep']])
  expect(sequenceOf(call({ touch: { op: 'run', paths: [], what: 'npm test' } })).length).toBe(0)
  expect(sequenceOf(call({ touch: { op: 'run', paths: [], what: 'cd /a && npm test' } })).length).toBe(2)
  // The glyphs: the terminal's prompt for a command, one each for read, edit, write; none for a call that is not mapped.
  const op = (o: string) => glyph(call({ touch: { op: o, paths: [] } }))
  expect([op('run'), op('read'), op('edit'), op('write')]).toEqual(['❯_', '≡', '✎', '✚'])
  expect([op('other'), glyph(call({ name: 'TodoWrite' }))]).toEqual(['', ''])
  // A tool an MCP server gave the agent has its own glyph, whatever it touched.
  expect([glyph(call({ name: 'mcp__github__search' })), glyph(call({ name: 'mcp__fs__read', touch: { op: 'read', paths: ['/a'] } })), glyph(call({ name: 'mcpish' }))]).toEqual(['◈', '◈', ''])
})

test('the details of a shell call show its commands as a tree, and the row is named by the first that is not a cd', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'sq' })
  await $.tool.call({ tool: 'Bash', command: 'cd /p && sed -n 1p f | grep -E "Test" || echo none' } as never)
  await $.turn.complete({ turnId: 'sq', reason: 'answer', answer: 'done' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'view-tree' })
  const row = await ui.find({ type: 'Button', text: /\bsed\b/ })
  expect(row).toBeDefined()
  await ui.press({ key: row?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /^COMMANDS$/ })).toBeDefined()
  // Each command by its name only, with its operator before it; the first is the cd.
  const lines = (await ui.findAll({ type: 'Text' })).map(x => x.text ?? '').filter(x => /^[├└│ ]*─?\s?(&&|\|\||\|)?\s?(cd|sed|grep|echo)$/.test(x.trim()) || /(cd|sed|grep|echo)$/.test(x))
  expect(lines.some(x => x.includes('cd'))).toBe(true)
  expect(lines.some(x => x.includes('&& sed'))).toBe(true)
  expect(lines.some(x => x.includes('| grep'))).toBe(true)
  expect(lines.some(x => x.includes('|| echo'))).toBe(true)
  expect(await ui.find({ type: 'Text', text: /&& runs the next only if this succeeded · \| feeds this one's output to the next · \|\| runs the next only if this failed/ })).toBeDefined()
  await ui.unmount()
})

test('a call shows what it involved under its row, in the tree and the waterfall, and a click opens the details', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'look into login', turnId: 'tr' })
  await $.tool.call({ tool: 'Read', file_path: '/p/src/login.ts' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/login.ts', old_string: 'a', new_string: 'b\nc' } as never)
  await $.tool.call({ tool: 'WebFetch', url: 'https://x.dev/docs/auth', prompt: 'summarize' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  await $.turn.complete({ turnId: 'tr', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const involved = async () => (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('open:res:'))
  await ui.press({ key: 'view-tree' })
  // What a call involved is shut until it is opened: each call with something has an arrow, and nothing under it.
  expect(await involved()).toEqual([])
  const arrows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('fold:open:'))
  expect(arrows.length).toBe(4)
  expect(arrows.every(b => b.text?.startsWith('▸'))).toBe(true)
  // Each call opens on its own.
  await ui.press({ key: arrows[2]?.key ?? '' })
  expect((await involved()).map(b => b.text)).toEqual(['↗ x.dev/docs/auth fetch'])
  for (const a of [arrows[0], arrows[1], arrows[3]]) await ui.press({ key: a?.key ?? '' })
  for (const view of ['view-tree', 'view-waterfall']) {
    await ui.press({ key: view })
    // A file is shown by its name only, with what was done to it; an address without its scheme; a command whole.
    expect((await ui.findAll({ type: 'Button' })).filter(b => /^[≡✎] login\.ts (read|edit)/.test(b.text ?? '')).map(b => b.text)).toEqual([
      '≡ login.ts read',
      '✎ login.ts edit +2 −1',
    ])
    expect(await ui.find({ type: 'Button', text: /^↗ x\.dev\/docs\/auth fetch$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: /^\$ npm test run$/ })).toBeDefined()
  }

  // A click on the file shows its whole path and every call of the prompt that involved it.
  const file = await ui.find({ type: 'Button', text: /^✎ login\.ts edit/ })
  await ui.press({ key: file?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /^\/p\/src\/login\.ts$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 calls in this prompt/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^Read \d+ms$/ })).toBeDefined()
  // The address shows whole too.
  const link = await ui.find({ type: 'Button', text: /^↗ x\.dev/ })
  await ui.press({ key: link?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /^https:\/\/x\.dev\/docs\/auth$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /address · fetch by WebFetch/ })).toBeDefined()
  await ui.press({ key: 'close' })

  // The arrow shuts them again.
  await ui.press({ key: arrows[2]?.key ?? '' })
  expect((await involved()).some(b => b.text?.startsWith('↗'))).toBe(false)
  await ui.unmount()
})


test('what the model writes between calls is a row each: its thinking and its reply, in order with the calls', async ($, on) => {
  quiet(on)
  on('turn.step', async function* (_, e) {
    // A response streams its thinking and its text in blocks, each in pieces, then asks for a call.
    yield { kind: 'thinking', index: 0, text: 'Where is the config ' } as never
    yield { kind: 'thinking', index: 0, text: 'read?' } as never
    yield { kind: 'text', index: 1, text: "I'll read " } as never
    yield { kind: 'text', index: 1, text: 'the file.' } as never
    return { turnId: e.turnId, index: e.index, answer: "I'll read the file.", toolUses: [], stopReason: 'tool_use', usage: null } as never
  })
  on('tool.call', () => ({ result: {}, text: 'code' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'fix it', turnId: 'nt' })
  const seen: string[] = []
  for await (const chunk of $.turn.step({ turnId: 'nt', index: 0, model: 'claude-opus-5-5' } as never)) {
    seen.push((chunk as { text: string }).text)
  }
  // The chunks go on to the engine untouched.
  expect(seen.join('')).toBe("Where is the config read?I'll read the file.")
  await $.tool.call({ tool: 'Read', file_path: '/a.ts' })
  await $.turn.complete({ turnId: 'nt', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const thinking = await ui.find({ type: 'Button', text: /Thinking.*Where is the config read\?/ })
  const reply = await ui.find({ type: 'Button', text: /Reply.*I'll read the file\./ })
  const read = await ui.find({ type: 'Button', text: /Read/ })
  expect(thinking).toBeDefined()
  expect(reply).toBeDefined()
  expect(read).toBeDefined()
  // Thinking, then the reply, then the call.
  const keys = [thinking?.key, reply?.key, read?.key].map(String)
  expect(keys[0]).toMatch(/note:0:0$/)
  expect(keys[1]).toMatch(/note:0:1$/)

  // The details name what it is and show the whole text; the summary counts calls, not notes.
  await ui.press({ key: thinking?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /the model's thinking between calls/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /THINKING/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Where is the config read\?/ })).toBeDefined()
  await ui.unmount()
})

test('a cancelled prompt in a narrow pane keeps its own words: the tag gives way, the details still say why', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'migrate the billing tables and then rerun the whole suite', turnId: 'nc' })
  await $.turn.complete({ turnId: 'nc', reason: 'aborted', isAborted: true, answer: '' } as never)

  for (const [columns, key] of [[52, 'view-tree'], [52, 'view-waterfall'], [100, 'view-waterfall']] as const) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'desktop' })
    await ui.press({ key })
    // The words of the prompt are on its row, as many as the width has room for (at 52 columns, its first ones).
    expect(await ui.find({ type: 'Text', text: columns > 60 ? /migrate the billing/ : /migrate/ })).toBeDefined()
    await ui.unmount()
  }
  // The details say why it failed.
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 52 }, surface: 'desktop' })
  await ui.press({ key: 'open:nc' })
  expect(await ui.find({ type: 'Text', text: /interrupted/ })).toBeDefined()
  await ui.unmount()
})

test("a background subagent's result goes on the same prompt, and an agent Claude Code runs by itself is not drawn", async ($, on) => {
  quiet(on)
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  on('agent.spawn', () => ({ agentId: 'ag1', model: 'claude-haiku-5-5' }) as never)
  on('tool.call', () => ({ result: {}, text: 'ok' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'run the demo', turnId: 'p1' })
  await $.agent.spawn({ subagentType: 'helper', description: 'Run helper', prompt: 'go' } as never)
  await $.turn.complete({ turnId: 'p1', reason: 'answer', answer: 'running in the background' } as never)
  // Claude Code's own agent says something after the turn, and is never spawned.
  for await (const _ of $.turn.step({ turnId: 'internal', agentId: 'internal', index: 0, model: 'claude-haiku-5-5' } as never)) void _
  await $.turn.complete({ turnId: 'p1', reason: 'answer', answer: 'running in the background' } as never)
  // The helper's result comes back as a message of its own.
  await $.turn.start({ text: '<task-notification>\n<task-id>ag1</task-id>\n</task-notification>', turnId: 'p2' })
  await $.turn.complete({ turnId: 'p2', reason: 'answer', answer: 'the helper says done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'open:p1' })).toBeDefined()
  // One prompt, not two, and one subagent: the helper.
  expect(await ui.find({ type: 'Button', key: 'open:p2' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /task-notification/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^subagent\b/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /1 subagent · helper/ })).toBeDefined()
  await ui.unmount()
})

test('a path inside the session folder is shown relative to it, any other as it is', () => {
  expect(relativeTo('/work/proj', '/work/proj/src/a.ts')).toBe('src/a.ts')
  expect(relativeTo('/work/proj/', '/work/proj/src/a.ts')).toBe('src/a.ts')
  // A sibling that starts with the same letters is not inside it.
  expect(relativeTo('/work/proj', '/work/project/a.ts')).toBe('/work/project/a.ts')
  expect(relativeTo('/work/proj', '/etc/hosts')).toBe('/etc/hosts')
  expect(relativeTo(undefined, '/work/proj/a.ts')).toBe('/work/proj/a.ts')
  expect(relativeTo('C:\\Work\\proj', 'c:\\work\\proj\\src\\a.ts')).toBe('src/a.ts')
})

test('a file call has a short argument; a shell call, a search and a path outside the folder have none', () => {
  const read = { op: 'read' as const, paths: ['/work/proj/src/a.ts'] }
  expect(shortArg('/work/proj/src/a.ts', read, '/work/proj')).toBe('src/a.ts')
  expect(shortArg('/work/proj/src/a.ts', { op: 'edit', paths: read.paths }, '/work/proj')).toBe('src/a.ts')
  expect(shortArg('/work/proj/src/a.ts', { op: 'write', paths: read.paths }, '/work/proj')).toBe('src/a.ts')
  expect(shortArg('/work/proj/src/a…', read, '/work/proj')).toBe('src/a.ts')
  expect(shortArg('/work/proj/src/a.ts', read, undefined)).toBeUndefined()
  expect(shortArg('/etc/hosts', { op: 'read', paths: ['/etc/hosts'] }, '/work/proj')).toBeUndefined()
  expect(shortArg('ls', { op: 'run', paths: [], what: 'ls' }, '/work/proj')).toBeUndefined()
  expect(shortArg('foo', { op: 'search', paths: ['/work/proj'], what: 'foo' }, '/work/proj')).toBeUndefined()
  expect(shortArg('a pattern', read, '/work/proj')).toBeUndefined()
})

test('a row shows the relative path and the node keeps the whole one', () => {
  const n = { id: 'r', kind: 'tool', name: 'Read', arg: '/work/proj/src/a.ts', argShort: 'src/a.ts', status: 'ok', start: 0, end: 1 } as const
  expect(toolArg(n)).toBe('src/a.ts')
  expect(argOf(n)).toBe('src/a.ts')
  expect(n.arg).toBe('/work/proj/src/a.ts')
  expect(toolArg({ ...n, argShort: undefined })).toBe('/work/proj/src/a.ts')
})

test('a file call is drawn with its path relative to the session folder, and its details keep the whole path', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('session.cwd', () => ({ value: '/p' }))
  await $.session.start({ cwd: '/p', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'look', turnId: 'tr' })
  await $.tool.call({ tool: 'Read', file_path: '/p/src/login.ts' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/etc/hosts' } as never)
  await $.turn.complete({ turnId: 'tr', reason: 'answer', answer: 'done' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'view-tree' })
  const rows = (await ui.findAll({ type: 'Button' })).map(b => b.text ?? '')
  // Inside the folder: relative. Outside it: as it is.
  expect(rows.some(t => /Read src\/login\.ts/.test(t))).toBe(true)
  expect(rows.some(t => /\/p\/src\/login\.ts/.test(t))).toBe(false)
  expect(rows.some(t => /Read \/etc\/hosts/.test(t))).toBe(true)

  // A click opens the call, whose input names the whole path.
  const row = await ui.find({ type: 'Button', text: /Read src\/login\.ts/ })
  await ui.press({ key: row?.key ?? '' })
  expect(await ui.find({ type: 'Text', text: /file_path: \/p\/src\/login\.ts/ })).toBeDefined()
})
