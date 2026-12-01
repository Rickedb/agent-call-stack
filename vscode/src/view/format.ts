import type { Node, Usage } from '../types'
import { toolOp } from '../names'
import type { Resource } from '../resources'

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

export const clip = (s: string, n: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  if (n <= 0) return ''
  return one.length > n ? one.slice(0, Math.max(1, n - 1)) + '…' : one
}

export const dur = (ms: number): string => {
  const m = Math.max(0, ms)
  if (m < 1000) return `${Math.round(m)}ms`
  if (m < 60000) return `${(m / 1000).toFixed(1)}s`
  return `${Math.floor(m / 60000)}m ${Math.round((m % 60000) / 1000)}s`
}

// A text's size in tokens. Copilot's hooks give no token counts, so every row is
// estimated alike, at four characters a token, and drawn with a "~". The length
// is the whole text's, not the cut one the log keeps.
export const sizeOf = (n: Node, which: 'input' | 'output'): number =>
  (which === 'input' ? (n.inputLen ?? n.input?.length) : (n.outputLen ?? n.output?.length)) ?? 0

export const fmtTokens = (n: number): string =>
  n < 1000
    ? `${n}`
    : n < 10_000
      ? `${(n / 1000).toFixed(1)}k`
      : n < 1_000_000
        ? `${Math.round(n / 1000)}k`
        : `${(n / 1_000_000).toFixed(1)}M`

/** A model id as a person says it: `copilot/gpt-4.1` is `gpt-4.1`, `claude-opus-5-5-20260101` is `opus-5-5`. */
export const modelName = (m: string): string =>
  m.replace(/^[^/]+\//, '').replace(/^claude-/, '').replace(/-\d{8}(?=\]|$)/, '')

/** `~340 tok` for a count of estimated tokens. */
export const tokCount = (tokens: number): string => `~${fmtTokens(tokens)} tok`

/** `340 tok` for a count of tokens the API reported. */
export const tokExact = (tokens: number): string => `${fmtTokens(tokens)} tok`

const pct = (a: number, b: number): number => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0)

/** What the API reported for the prompt and its subagents: in (cached or not), out, total. */
export const tokensText = (u: Usage): string => {
  const sent = u.input + u.cacheRead + u.cacheWrite
  return `in ${tokExact(sent)} · out ${tokExact(u.output)} · total ${tokExact(sent + u.output)} (reported)`
}

/** How much of the input the cache served. */
export const cacheText = (u: Usage): string => {
  const sent = u.input + u.cacheRead + u.cacheWrite
  return `${pct(u.cacheRead, sent)}% of input from cache · ${tokExact(u.cacheRead)} read · ${tokExact(u.cacheWrite)} written`
}

/** The models of a prompt: each with whether the prompt ran on it and how many subagents did. */
export const modelsText = (models: { model: string; main: boolean; agents: number }[]): string =>
  models
    .map(m => {
      const who = [m.main ? 'prompt' : '', m.agents ? `${m.agents} ${m.agents === 1 ? 'subagent' : 'subagents'}` : ''].filter(Boolean)
      return `${modelName(m.model)} (${who.join(', ')})`
    })
    .join(' · ')

/** `~340 tok`, or `—` for a text there is none of (yet). */
export const tokText = (n: Node, which: 'input' | 'output'): string => {
  const len = sizeOf(n, which)
  return len > 0 ? `~${fmtTokens(Math.ceil(len / 4))} tok` : '—'
}

const KIND_ICON = { prompt: '💬', agent: '🤖', tool: '🔧' } as const
const NOTE_ICON: Record<string, string> = { Thinking: '🧠', Reply: '🗨️' }
// What a tool call did, when it is known: a shell command has the terminal's prompt, a file call the
// icon of reading, editing or writing. Any other call keeps the tool's own.
const TOOL_ICON: Record<string, string> = { run: '❯_', read: '📖', edit: '✏️', write: '📝', search: '🔍', web: '🌐', mcp: '🔌', skill: '🎓' }
export const icon = (n: Node): string =>
  n.kind === 'event'
    ? n.name === 'Compact'
      ? '🗜️'
      : n.name === 'Steering'
        ? '🧭'
        : '⚠️'
    : n.kind === 'note'
      ? (NOTE_ICON[n.name] ?? '💭')
      : n.kind === 'tool'
        ? (TOOL_ICON[toolOp(n) ?? ''] ?? KIND_ICON.tool)
        : KIND_ICON[n.kind]
export const mark = (n: Node): string => (n.status === 'run' ? '●' : n.status === 'ok' ? '✓' : '✗')
export const statusWord = (n: Node): string => (n.status === 'run' ? 'Running' : n.status === 'ok' ? 'Done' : 'Failed')

// A class per tint; the stylesheet maps each to the editor theme's colors.
export const tint = (n: Node): string =>
  n.status === 'err'
    ? 'err'
    : n.status === 'run'
      ? 'run'
      : n.kind === 'prompt'
        ? 'prompt'
        : n.kind === 'agent'
          ? 'agent'
          : n.kind === 'note'
            ? 'note'
            : 'tool'

export const span = (n: Node, now: number): number => (n.end ?? now) - n.start

// Lines added and taken out: nothing when neither.
export const delta = (added: number, removed: number): string =>
  added || removed
    ? `<span class="tv-delta" title="Lines added and taken out, from the call's arguments"><span class="tv-add">+${added}</span> <span class="tv-del">−${removed}</span></span>`
    : ''

// An icon for each thing a call involved, by what the call did with it, as the rows' own icons say it:
// a command the terminal's prompt, a file read, edited or written, a folder searched, an address fetched, a search.
const RES_ICON: Record<string, string> = { read: '📖', edit: '✏️', write: '📝', 'searched in': '📂', touched: '📄' }
export const resGlyph = (r: Pick<Resource, 'kind' | 'op'>): string =>
  r.kind === 'command' ? '❯_' : r.kind === 'link' ? '🌐' : r.kind === 'query' ? '🔍' : r.kind === 'more' ? '' : (RES_ICON[r.op] ?? '📄')

export const button = (act: string, label: string, attrs = '', cls = ''): string =>
  `<button class="btn ${cls}" data-act="${act}" ${attrs}>${label}</button>`
