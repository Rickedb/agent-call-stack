import type { Node } from '../types'
import { isSkill, skillOf, toolName } from '../names'
import { callsOn, type Resource } from '../resources'
import { block } from './blocks'
import { sequenceHtml } from './sequence'
import { compactLine, permLine } from './tags'
import { promptOf, timesOf } from './context'
import { modelOf } from '../stats'
import { button, delta, dur, esc, icon, mark, modelName, resGlyph, span, statusWord, tint, tokExact, tokText } from './format'
import type { Ctx } from './types'

/** One line of a modal's facts: a label and what it says, in a grid so that the labels line up. */
const fact = (label: string, value: string, tone = ''): string =>
  `<span class="mk">${esc(label)}</span><span class="mv${tone ? ` ${tone}` : ''}">${esc(value)}</span>`

/**
 * A row's details, in a modal over the view: its state, timing, sizes, then its input and output. A click on the backdrop, the close
 * buttons or Esc (media/main.js) closes it. The view can be short, so the body
 * scrolls inside the dialog and not the page behind.
 */
export const modal = (c: Ctx, n: Node): string => {
  const { t0, t1 } = timesOf(c, promptOf(c, n))
  const took = span(n, c.v.now)
  const model = modelOf(c.list, n)
  const title = n.kind === 'prompt' ? `Prompt ${c.promptNo.get(n.id)}` : toolName(n)
  return `<div class="overlay">
    <div class="backdrop" data-act="close"></div>
    <div class="modal tint-${tint(n)}-border" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="modal-head">
        <div class="modal-title">
          <b class="tint-${tint(n)}">${icon(n)} ${mark(n)}</b> <b>${esc(title)}</b>
          <span class="dim"> · ${n.kind} · ${statusWord(n)}</span>
        </div>
        ${button('close', '✕', 'title="Close (Esc)" aria-label="Close"', 'plain')}
      </div>
      <div class="modal-body">
        ${n.arg && n.kind !== 'prompt' ? `<div class="modal-arg">${esc(n.arg)}</div>` : ''}
        <div class="mfacts">
          ${fact('Time', `started +${dur(n.start - t0)} · took ${dur(took)} · ${Math.min(100, Math.round((took / t1) * 100))}% of prompt`)}
          ${fact('Size', n.kind === 'note' ? `${n.name === 'Thinking' ? "the model's thinking" : 'what the model wrote'} between calls · ${tokText(n, 'output')}` : `input ${tokText(n, 'input')} · output ${tokText(n, 'output')}`)}
          ${
            n.usage
              ? fact(
                  'Reported',
                  `in ${tokExact(n.usage.input + n.usage.cacheRead + n.usage.cacheWrite)} (${tokExact(n.usage.cacheRead)} cached) · out ${tokExact(n.usage.output)}${n.kind === 'prompt' ? ' · subagents not included' : ''}`,
                )
              : ''
          }
          ${model && n.kind !== 'event' ? fact(n.model ? 'Model' : 'Called by', modelName(model)) : ''}
          ${n.why && n.kind !== 'event' ? fact('Why', n.why, 'tint-err') : ''}
          ${n.compact ? fact('Compaction', compactLine(n.compact)) : ''}
          ${n.perm ? fact('Approval', permLine(n.perm)) : ''}
          ${
            n.transcript
              ? `<span class="mk">Transcript</span><span class="mv transcript"><span class="mono" title="${esc(n.transcript)}">${esc(n.transcript)}</span> ${button('copyTranscript', 'Copy path', `data-id="${esc(n.id)}"`, 'plain')}</span>`
              : ''
          }
          ${
            isSkill(n) && skillOf(n)
              ? `<span class="mk">Skill</span><span class="mv transcript"><span class="mono">${esc(skillOf(n))}</span> ${button('openSkill', 'Open skill file', `data-id="${esc(n.id)}"`, 'plain')}</span>`
              : ''
          }
        </div>
        ${n.name === 'Steering' && n.kind === 'event' ? '<div class="mnote dim">you sent this while the prompt was running, to steer it</div>' : ''}
        ${n.kind === 'note' ? '<div class="mnote dim">read from the transcript: its time is the model\'s, from the line before it to this one</div>' : ''}
        ${n.hist ? '<div class="mnote dim">read back from the transcript, from before the hooks: its times are when each line was written, so a wait for you is in them, and what you were asked is not known</div>' : ''}
        ${sequenceHtml(n)}
        ${block(c, n, 'input')}
        ${block(c, n, 'output')}
      </div>
      <div class="modal-foot">${button('close', 'Close', '', '')}</div>
    </div>
  </div>`
}

const KIND = { file: 'file', link: 'address', command: 'command', query: 'search', more: '' } as const

/**
 * The details of something a call involved, in a modal: the whole path, address or command, what the
 * call did with it, and every call of the prompt that involved the same one, each a button that opens
 * that call's details.
 */
export const resourceModal = (c: Ctx, call: Node, r: Resource): string => {
  const same = callsOn(c.below(promptOf(c, call)), r)
  const added = same.reduce((n, x) => n + x.added, 0)
  const removed = same.reduce((n, x) => n + x.removed, 0)
  const title = `${resGlyph(r)} ${r.label}`
  return `<div class="overlay">
    <div class="backdrop" data-act="close"></div>
    <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="modal-head">
        <div class="modal-title">
          <b>${esc(title)}</b>
          <span class="dim"> · ${KIND[r.kind]} · ${esc(r.op)} by ${esc(toolName(call))} ${dur(span(call, c.v.now))}</span>
        </div>
        ${button('close', '✕', 'title="Close (Esc)" aria-label="Close"', 'plain')}
      </div>
      <div class="modal-body">
        <div class="modal-arg${r.kind === 'command' ? ' mono' : ''}">${esc(r.full)}</div>
        ${r.kind === 'command' ? sequenceHtml(call) : ''}
        ${r.added || r.removed ? `<div class="dim">this call ${delta(r.added, r.removed)}</div>` : ''}
        ${
          same.length > 1 || added || removed
            ? `<div class="dim">${same.length} ${same.length === 1 ? 'call' : 'calls'} in this prompt${added || removed ? ` · in all ${delta(added, removed)}` : ''}</div>
        <div class="tv-calls">${same
          .map(
            x =>
              `<button class="tv-call ${x.node.status === 'err' ? 'tint-err' : 'dim'}${x.node.id === call.id ? ' sel' : ''}" data-act="select" data-id="${esc(x.node.id)}">${esc(toolName(x.node))} ${dur(span(x.node, c.v.now))}${x.node.status === 'err' ? ' ✗' : ''}${x.node.status === 'ok' ? delta(x.added, x.removed) : ''}</button>`,
          )
          .join('')}</div>`
            : ''
        }
      </div>
      <div class="modal-foot">${button('select', 'Open the call', `data-id="${esc(call.id)}"`, '')}${button('close', 'Close', '', '')}</div>
    </div>
  </div>`
}
