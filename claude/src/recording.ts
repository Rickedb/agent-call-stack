import type { EngineInterface, On } from 'claude-code'

import type { Node } from '../types'
import { clip, describe, failureWord, fmtTokens, summarize } from './format'
import { shortArg } from './names'
import { touchOf } from './touch'
import { addUsage, guard, keep, patch, patchPerm, settle, upsert } from './nodes'
import { isSteer } from './steer'
import { foldIds, readNodes, readRoot, setRoot, updateNodes } from './state'

// Says which model a row ran on; nothing is written when it is already said, since
// every model response of a turn asks.
async function noteModel($: EngineInterface, id: string, model: string | undefined) {
  if (!model) return
  const row = (await readNodes($)).find(n => n.id === id)
  if (!row || row.model === model) return
  await updateNodes($, list => patch(list, id, { model }))
}

// What the model wrote in one block of a step: its thinking, or a piece of its reply.
type Block = { name: 'Thinking' | 'Reply'; text: string; start: number; isDrawn: boolean }

// Claude Code hands a background subagent's result back as a message of its own (`<task-notification>`): the
// model's next turn on the same request, not something the person typed. Its turn goes on the prompt before it.

/** The folder the session runs in, to show file paths relative to it; none when the engine cannot say. */
const folder = async ($: EngineInterface): Promise<string | undefined> => {
  try {
    const dir = await $.session.cwd()
    return typeof dir === 'string' && dir ? dir : undefined
  } catch {
    return undefined
  }
}

const NOTIFICATION = /^\s*<task-notification>/
const joined = new Map<string, string>()
const rowOf = (turnId: string) => joined.get(turnId) ?? turnId

// An agent row made for a subagent's note or call before its spawn is seen stays unnamed. One that never got a
// name or a call of its own, once the prompt ended, was an agent Claude Code runs by itself: it is not drawn.
const isStray = (list: Node[], n: Node) =>
  n.kind === 'agent' &&
  n.name === 'subagent' &&
  n.arg === '' &&
  n.inputLen === undefined &&
  !list.some(c => c.parent === n.id && c.kind !== 'note')
const withoutStrays = (list: Node[]): Node[] => {
  const gone = new Set(list.filter(n => isStray(list, n)).map(n => n.id))
  return gone.size ? list.filter(n => !gone.has(n.id) && !(n.parent && gone.has(n.parent))) : list
}

// A note is a row under the prompt (or the subagent) whose loop wrote it, drawn running from the block's
// first piece and settled when the step ends, with its whole text.
async function putNote(
  $: EngineInterface,
  at: { turnId: string; index: number; agentId?: string },
  key: number,
  b: Block,
  isDone: boolean,
) {
  const id = `${at.turnId}:${at.agentId ?? ''}:note:${at.index}:${key}`
  const rootId = await readRoot($)
  const parent = at.agentId ? `a:${at.agentId}` : rowOf(at.turnId)
  const text = isDone ? await keep($, id, 'output', b.text) : {}
  const now = Date.now()
  await updateNodes($, list => {
    // A subagent's note may come before its spawn settles.
    const withAgent =
      at.agentId && !list.some(n => n.id === parent)
        ? upsert(list, { id: parent, parent: rootId || undefined, kind: 'agent', name: 'subagent', arg: '', status: 'run', start: now })
        : list
    return upsert(withAgent, {
      id,
      parent,
      kind: 'note',
      name: b.name,
      arg: isDone ? clip(b.text, 160) : '',
      status: isDone ? 'ok' : 'run',
      start: b.start,
      ...(isDone ? { end: now, ...text } : {}),
    })
  })
}

// A response the model stopped in a way that is a problem, in the words a person says it.
const STOPS: Record<string, string> = {
  max_tokens: 'the reply hit the output limit',
  model_context_window_exceeded: 'the context window is full',
}

// Puts an error row under the prompt (or the subagent) whose model request stopped badly.
async function noteStop(
  $: EngineInterface,
  at: { turnId: string; index: number; agentId?: string },
  stop: string | null,
) {
  const what = stop ? STOPS[stop] : undefined
  if (!what) return
  const now = Date.now()
  await updateNodes($, list =>
    upsert(list, {
      id: `${at.turnId}:stop:${at.index}`,
      parent: at.agentId ? `a:${at.agentId}` : rowOf(at.turnId),
      kind: 'event',
      name: 'Error',
      arg: what,
      status: 'err',
      start: now,
      end: now,
      why: what,
    }),
  )
}

// How long the tool itself ran, which leaves out the person's answer and the hooks. Only a call that
// was asked needs it (to tell its wait from its run), so nothing is written for the rest.
async function ranFor($: EngineInterface, id: string, ms: number | undefined) {
  if (ms === undefined) return
  const was = (await readNodes($)).find(n => n.id === id)
  if (was?.perm?.decision !== 'ask') return
  await updateNodes($, list => patchPerm(list, id, { ran: ms }))
}

// A message the person sent while the prompt works: a row inside the prompt, with its text. One seen twice
// (as a prompt typed over the turn, then as a turn that started) is drawn once.
const addSteer = async ($: EngineInterface, parent: string, key: string, text: string): Promise<void> => {
  const now = Date.now()
  const arg = clip(text, 160)
  const was = (await readNodes($)).some(n => n.parent === parent && n.name === 'Steering' && n.arg === arg && now - n.start < 5000)
  if (was) return
  const id = `s:${key}`
  const kept = await keep($, id, 'input', text)
  await updateNodes($, list => upsert(list, { id, parent, kind: 'event', name: 'Steering', arg, status: 'ok', start: now, end: now, ...kept }))
}

// What is seen of the work, as it happens: a prompt, a subagent, a tool call
// and its result, each a row in the state.
export const recording = (on: On) => {
  // A prompt typed over a running turn with a plain Enter steers it: the engine hands it to the turn, and the
  // hook sees it here, with the id of the turn it was typed over (one the person asked to wait has its own turn).
  on('prompt.submit', async ($, e, next) => {
    const out = await next(e)
    if (isSteer(e) && e.turnId && 'text' in out) {
      const turnId = e.turnId
      await guard($, 'steering', async () => {
        const id = rowOf(turnId)
        const row = (await readNodes($)).find(n => n.id === id && n.kind === 'prompt' && n.status === 'run')
        if (row) await addSteer($, row.id, `${turnId}:${Date.now()}`, e.text)
      })
    }
    return out
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && NOTIFICATION.test(e.text ?? '')) {
      // A background subagent's result: the prompt that started it goes on, it is not a new one.
      const prev = await readRoot($)
      if (prev && (await readNodes($)).some(n => n.id === prev && n.kind === 'prompt')) {
        joined.set(e.turnId, prev)
        await guard($, 'prompt', async () => {
          await updateNodes($, list => list.map(n => (n.id === prev ? { ...n, status: 'run' as const, end: undefined } : n)))
        })
        return next(e)
      }
    }
    if (e.agentId === undefined) {
      // A message sent while the prompt still works on its answer steers it: a row inside the prompt, not a new
      // prompt. The engine tells of a cancel at once, so a prompt that was cancelled is no longer running.
      const prev = await readRoot($)
      const running = prev ? (await readNodes($)).find(n => n.id === prev && n.kind === 'prompt' && n.status === 'run') : undefined
      if (prev && running && e.text) {
        joined.set(e.turnId, prev)
        await guard($, 'steering', () => addSteer($, prev, e.turnId, e.text))
        return next(e)
      }
      await guard($, 'prompt', async () => {
        const text = await keep($, e.turnId, 'input', e.text)
        await setRoot($, e.turnId)
        await updateNodes($, list =>
          upsert(list, {
            id: e.turnId,
            kind: 'prompt',
            name: 'Prompt',
            arg: clip(e.text || '(continued turn)', 160),
            status: 'run',
            start: Date.now(),
            ...text,
          }),
        )
        // A new prompt folds the ones before it; the person can open any again.
        const before = (await readNodes($)).filter(n => n.kind === 'prompt' && n.id !== e.turnId)
        await foldIds(
          $,
          before.map(n => n.id),
        )
      })
    }
    return next(e)
  })

  // The model of each response of the prompt's turn; a subagent's is known at its spawn.
  on('turn.step', async function* ($, e, next) {
    await guard($, 'model', () => noteModel($, rowOf(e.turnId), e.model))
    // The thinking and the text between calls arrive here as the response streams: a row for each block.
    const blocks = new Map<number, Block>()
    const stream = next(e)
    try {
      for await (const chunk of stream) {
        if (chunk.kind === 'text' || chunk.kind === 'thinking') {
          let b = blocks.get(chunk.index)
          if (!b) blocks.set(chunk.index, (b = { name: chunk.kind === 'thinking' ? 'Thinking' : 'Reply', text: '', start: Date.now(), isDrawn: false }))
          b.text += chunk.text
          if (!b.isDrawn && b.text.trim()) {
            b.isDrawn = true
            const key = chunk.index
            const row = b
            await guard($, 'note', () => putNote($, e, key, row, false))
          }
        }
        yield chunk
      }
    } finally {
      // Whether the step ended or was cut short, what was written is kept with its whole text.
      for (const [key, b] of blocks) {
        if (b.text.trim()) await guard($, 'note', () => putNote($, e, key, b, true))
      }
    }
    const step = await stream.result
    await guard($, 'stop', () => noteStop($, e, step.stopReason))
    return step
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId === undefined ? rowOf(e.turnId) : `a:${e.agentId}`
    await guard($, 'turn end', async () => {
      const status = e.reason === 'answer' ? 'ok' : 'err'
      const text = await keep($, id, 'output', e.answer || `(${e.reason})`)
      const used = e.usage
      // Why it did not end in an answer; an API error may have said more already (`classic.StopFailure`).
      const refusal = e.reason === 'refusal' ? e.refusal : undefined
      await updateNodes($, list => {
        const was = list.find(n => n.id === id)
        const why =
          e.reason === 'aborted'
            ? 'interrupted'
            : e.reason === 'refusal'
              ? `refused${refusal?.category ? ` (${refusal.category})` : ''}${refusal?.explanation ? `: ${clip(refusal.explanation, 160)}` : ''}`
              : e.reason === 'error'
                ? (was?.why ?? 'API error')
                : undefined
        return patch(list, id, {
          status,
          end: Date.now(),
          ...text,
          ...(why ? { why } : {}),
          ...(used ? { usage: addUsage(was?.usage, used) } : {}),
        })
      })
    })
    const out = await next(e)
    // What answered, as the API reports it: the last response's, which a fallback may have changed.
    await guard($, 'model', () => noteModel($, id, out.usage?.model))
    if (e.agentId === undefined) await guard($, 'agents', () => updateNodes($, withoutStrays))
    return out
  })

  on('agent.spawn', async ($, e, next) => {
    const out = await next(e)
    if ('agentId' in out && out.agentId) {
      await guard($, 'subagent', async () => {
        const id = `a:${out.agentId}`
        const parent = e.parentAgentId ? `a:${e.parentAgentId}` : await readRoot($)
        const text = await keep($, id, 'input', e.prompt)
        await updateNodes($, list =>
          upsert(list, {
            id,
            parent: parent || undefined,
            kind: 'agent',
            name: e.subagentType,
            arg: clip(e.description, 160),
            model: out.model,
            status: 'run',
            start: Date.now(),
            ...text,
          }),
        )
      })
    }
    return out
  })

  on('tool.call', async ($, e, next) => {
    // The Agent call is drawn as the subagent it starts.
    if (e.tool === 'Agent') return next(e)

    const id = e.tool_use_id
    await guard($, 'tool call', async () => {
      const rootId = await readRoot($)
      const parent = e.agentId ? `a:${e.agentId}` : rootId
      const args = e as unknown as Record<string, unknown>
      const given = await keep($, id, 'input', describe(args))
      const touch = touchOf(e.tool, args)
      const short = shortArg(summarize(args), touch, await folder($))
      await updateNodes($, list => {
        // A subagent's call may arrive before its spawn settles.
        const withAgent =
          e.agentId && !list.some(n => n.id === `a:${e.agentId}`)
            ? upsert(list, {
                id: `a:${e.agentId}`,
                parent: rootId || undefined,
                kind: 'agent',
                name: 'subagent',
                arg: '',
                status: 'run',
                start: Date.now(),
              })
            : list
        return upsert(withAgent, {
          id,
          parent: parent || undefined,
          kind: 'tool',
          name: e.tool,
          arg: summarize(args),
          // A file call's row shows its path relative to the folder Claude Code runs in; the details keep the whole.
          ...(short ? { argShort: short } : {}),
          status: 'run',
          start: Date.now(),
          ...given,
          ...(touch ? { touch } : {}),
        })
      })
    })
    const ran = await next(e)
    await guard($, 'tool result', async () => {
      const isDenied = 'deny' in ran && ran.deny !== undefined
      const failed = isDenied || ('isError' in ran && ran.isError === true)
      const text = isDenied ? `denied: ${ran.deny}` : 'text' in ran && ran.text ? ran.text : ''
      const got = await keep($, id, 'output', text)
      await updateNodes($, list => {
        const was = list.find(n => n.id === id)
        const end = Date.now()
        return patch(list, id, { status: failed ? 'err' : 'ok', end, ...got, ...settle(was, failed, end) })
      })
    })
    return ran
  })

  // The engine's verdict on letting the call run. It comes after the call's row is drawn and before the
  // person is asked, so the row learns here that it will wait.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    const id = e.tool_use_id
    if (id) {
      await guard($, 'permission', () =>
        updateNodes($, list =>
          patchPerm(list, id, {
            decision: verdict.decision,
            reason: verdict.reason,
            rule: verdict.rule,
            by: verdict.plugin ?? verdict.hook ?? verdict.setting,
          }),
        ),
      )
    }
    return verdict
  })

  on('classic.PostToolUse', async ($, e, next) => {
    await guard($, 'permission', () => ranFor($, e.tool_use_id, e.duration_ms))
    return next(e)
  })
  on('classic.PostToolUseFailure', async ($, e, next) => {
    await guard($, 'permission', () => ranFor($, e.tool_use_id, e.duration_ms))
    return next(e)
  })

  // An ask the person did not answer yes to, or that a classifier refused, with its reason.
  on('classic.PermissionDenied', async ($, e, next) => {
    await guard($, 'permission', () =>
      updateNodes($, list => patchPerm(list, e.tool_use_id, { refused: true, reason: e.reason })),
    )
    return next(e)
  })

  // Where the transcript is kept: the session's, known when a turn ends; a subagent's own, when it stops.
  on('classic.Stop', async ($, e, next) => {
    await guard($, 'transcript', async () => {
      const id = await readRoot($)
      if (id && e.transcript_path) await updateNodes($, list => patch(list, id, { transcript: e.transcript_path }))
    })
    return next(e)
  })
  on('classic.SubagentStop', async ($, e, next) => {
    await guard($, 'transcript', async () => {
      const path = e.agent_transcript_path
      if (path) await updateNodes($, list => patch(list, `a:${e.agent_id}`, { transcript: path }))
    })
    return next(e)
  })

  // Why the turn failed, from the API: rate limit, overloaded, billing, and so on.
  on('classic.StopFailure', async ($, e, next) => {
    await guard($, 'error', async () => {
      const id = e.agent_id ? `a:${e.agent_id}` : await readRoot($)
      const why = `${failureWord(e.error)}${e.error_details ? `: ${clip(e.error_details, 160)}` : ''}`
      await updateNodes($, list => patch(list, id, { why }))
    })
    return next(e)
  })

  // A compaction is a row under the prompt it happened in: when it began and ended, what it was told
  // to keep, how much it saved, and the summary it left.
  on('session.compact', async ($, e, next) => {
    // A precompute installs nothing: it is a computation ahead of time, not a compaction.
    if (e.trigger === 'precompute') return next(e)
    const start = Date.now()
    const id = `c:${start}`
    await guard($, 'compaction', async () => {
      const parent = e.agentId ? `a:${e.agentId}` : await readRoot($)
      if (!parent) return
      const text = e.instructions ? await keep($, id, 'input', e.instructions) : {}
      await updateNodes($, list =>
        upsert(list, {
          id,
          parent,
          kind: 'event',
          name: 'Compact',
          arg: e.trigger,
          status: 'run',
          start,
          ...text,
          compact: { trigger: e.trigger, messagesBefore: e.messages.length },
        }),
      )
    })
    try {
      const out = await next(e)
      await guard($, 'compaction', () =>
        updateNodes($, list => {
          const was = list.find(n => n.id === id)
          const compact = { ...was?.compact, trigger: e.trigger }
          if (out.skip !== undefined) {
            return patch(list, id, {
              status: 'ok',
              end: Date.now(),
              arg: `${e.trigger} · skipped: ${clip(out.skip, 100)}`,
              compact: { ...compact, skipped: out.skip },
            })
          }
          const saved =
            out.tokensBefore !== undefined && out.tokensAfter !== undefined
              ? ` · ${fmtTokens(out.tokensBefore)} → ${fmtTokens(out.tokensAfter)} tok`
              : ''
          return patch(list, id, {
            status: 'ok',
            end: Date.now(),
            arg: `${e.trigger}${saved}`,
            compact: {
              ...compact,
              before: out.tokensBefore,
              after: out.tokensAfter,
              messagesAfter: out.messages.length,
              ...(out.usage ? { usage: addUsage(undefined, out.usage) } : {}),
            },
          })
        }),
      )
      return out
    } catch (err) {
      await guard($, 'compaction', () =>
        updateNodes($, list =>
          patch(list, id, {
            status: 'err',
            end: Date.now(),
            why: err instanceof Error ? err.message : String(err),
          }),
        ),
      )
      throw err
    }
  })

  // The summary the compaction left, as the conversation continues from it.
  on('classic.PostCompact', async ($, e, next) => {
    await guard($, 'compaction', async () => {
      const row = [...(await readNodes($))].reverse().find(n => n.kind === 'event' && n.name === 'Compact' && !n.output)
      if (!row) return
      const text = await keep($, row.id, 'output', e.compact_summary)
      await updateNodes($, list => patch(list, row.id, text))
    })
    return next(e)
  })
}
