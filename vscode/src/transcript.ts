import * as fs from 'node:fs'
import * as path from 'node:path'

import { copilotHome } from './hooks'
import type { Session } from './model'
import type { Node, Usage } from './types'
import { clip } from './view/format'

/** How much of a transcript note is kept in memory; the transcript retains the whole text. */
export const NOTE_KEEP = 8000
/** A longer gap is more likely a wait than time spent thinking or replying. */
const NOTE_MAX_MS = 30 * 60_000

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

type Note = {
  id: string
  name: 'Thinking' | 'Reply'
  start: number
  t: number
  text: string
  len: number
  /** The subagent that wrote it, when the log says (the host's log holds its subagents' messages too). */
  agentId?: string
}

/** Incrementally reads the Copilot transcript records that contain model thinking and reply text. */
export class ParsedTranscript {
  notes: Note[] = []
  /** When the person cancelled a prompt (`abort`, `user_initiated`), as epoch milliseconds. */
  aborts: number[] = []
  /** The model each assistant message came from, in order: the one that ran, not the one picked in the chat. */
  models: { t: number; model: string; agentId?: string }[] = []
  /** What the person sent while a prompt ran (`delivery: steering`): the hooks do not fire for it, the log tells. */
  steers: { id: string; t: number; text: string; len: number }[] = []
  /** The tokens the API reported for each call, with when and for which subagent (none for the prompt's own). */
  usages: { t: number; usage: Usage; agentId?: string }[] = []
  offset = 0
  private rest = ''
  private last = 0
  private seq = 0
  private seen = new Set<string>()

  feed(chunk: string): void {
    const data = this.rest + chunk
    const end = data.lastIndexOf('\n')
    if (end < 0) {
      this.rest = data
      return
    }
    this.rest = data.slice(end + 1)
    for (const line of data.slice(0, end).split('\n')) this.line(line)
  }

  private line(line: string): void {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return
    }
    if (!isRec(value) || typeof value.timestamp !== 'string') return
    const t = Date.parse(value.timestamp)
    if (!Number.isFinite(t)) return

    if (value.type === 'assistant.message' && isRec(value.data)) {
      const data = value.data
      const id = typeof value.id === 'string' ? value.id : `${t}:${this.seq++}`
      const start = this.last > 0 && this.last <= t && t - this.last < NOTE_MAX_MS ? this.last : t
      const agentId = typeof value.agentId === 'string' && value.agentId ? value.agentId : undefined
      if (typeof data.model === 'string' && data.model) this.models.push({ t, model: data.model, ...(agentId ? { agentId } : {}) })
      this.add(id, 'Thinking', data.reasoningText, start, t, agentId)
      this.add(id, 'Reply', data.content, start, t, agentId)
    }
    // A message sent while the prompt works (a steer): not a prompt, and no hook tells of it.
    if (value.type === 'user.message' && isRec(value.data) && value.data.delivery === 'steering' && !value.data.source && !value.agentId) {
      const key = `steer:${typeof value.id === 'string' ? value.id : t}`
      const text = typeof value.data.content === 'string' ? value.data.content : ''
      if (text.trim() && !this.seen.has(key)) {
        this.seen.add(key)
        this.steers.push({ id: key, t, text: text.slice(0, NOTE_KEEP), len: text.length })
      }
    }
    // What a call cost, as the API counted it. Its input holds what the cache served and wrote, so those come off.
    if (value.type === 'session.usage_record' && isRec(value.data) && isRec(value.data.usage)) {
      const key = typeof value.id === 'string' ? value.id : ''
      if (!key || !this.seen.has(key)) {
        if (key) this.seen.add(key)
        const u = value.data.usage
        const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0)
        const cacheRead = n(u.cacheReadTokens)
        const cacheWrite = n(u.cacheWriteTokens)
        const agentId = typeof value.agentId === 'string' && value.agentId ? value.agentId : undefined
        this.usages.push({
          t,
          usage: { input: Math.max(0, n(u.inputTokens) - cacheRead - cacheWrite), output: n(u.outputTokens), cacheRead, cacheWrite },
          ...(agentId ? { agentId } : {}),
        })
      }
    }
    // A cancel (Esc, the stop button): the hooks say nothing of it, the agent's log does.
    if (value.type === 'abort' && isRec(value.data) && value.data.reason === 'user_initiated') this.aborts.push(t)
    this.last = t
  }

  private add(id: string, name: Note['name'], text: unknown, start: number, t: number, agentId?: string): void {
    if (typeof text !== 'string' || !text.trim()) return
    const key = `${id}:${name}`
    if (this.seen.has(key)) return
    this.seen.add(key)
    this.notes.push({ id: `n:${key}`, name, start, t, text: text.slice(0, NOTE_KEEP), len: text.length, ...(agentId ? { agentId } : {}) })
  }
}

const noteRow = (n: Note, parent: string): Node => ({
  id: `${parent}:${n.id}`,
  parent,
  kind: 'note',
  name: n.name,
  arg: clip(n.text, 160),
  status: 'ok',
  start: n.start,
  end: n.t,
  output: n.text,
  outputLen: n.len,
})

const steerRow = (m: { id: string; t: number; text: string; len: number }, parent: string): Node => ({
  id: `${parent}:${m.id}`,
  parent,
  kind: 'event',
  name: 'Steering',
  arg: clip(m.text, 160),
  status: 'ok',
  start: m.t,
  end: m.t,
  input: m.text,
  inputLen: m.len,
})

const sum = (list: Usage[]): Usage | undefined =>
  list.length
    ? list.reduce((t, u) => ({ input: t.input + u.input, output: t.output + u.output, cacheRead: t.cacheRead + u.cacheRead, cacheWrite: t.cacheWrite + u.cacheWrite }))
    : undefined

/** Where VS Code's agent host keeps a session's log, when it is there. */
const sessionLog = (id: string): string | undefined => {
  const file = path.join(copilotHome(), 'session-state', id, 'events.jsonl')
  return fs.existsSync(file) ? file : undefined
}

/** Reads notes for the prompt and any subagent with its own transcript path. */
export class TranscriptReader {
  private files = new Map<string, ParsedTranscript>()

  read(file: string): ParsedTranscript | undefined {
    try {
      const size = fs.statSync(file).size
      let parsed = this.files.get(file)
      if (parsed && size < parsed.offset) parsed = undefined
      if (!parsed) this.files.set(file, (parsed = new ParsedTranscript()))
      if (size > parsed.offset) {
        const fd = fs.openSync(file, 'r')
        try {
          const buf = Buffer.alloc(size - parsed.offset)
          const got = fs.readSync(fd, buf, 0, buf.length, parsed.offset)
          parsed.offset += got
          parsed.feed(buf.subarray(0, got).toString('utf8'))
        } finally {
          fs.closeSync(fd)
        }
      }
      return parsed
    } catch {
      return undefined
    }
  }

  apply(s: Session | undefined): void {
    if (!s) return
    const prompts = s.nodes.filter(n => n.kind === 'prompt')
    const notes: Node[] = []
    // The log a hook named, or, when none has yet (a prompt cancelled before any `Stop`), the one the host keeps
    // under the session's own id.
    const mainPath = [...prompts].reverse().find(p => p.transcript)?.transcript ?? sessionLog(s.id)
    const main = mainPath ? this.read(mainPath) : undefined
    if (main) {
      for (const t of main.aborts) if (s.cancelSettled(t, Date.now())) s.interrupt(t)
      const own = main.notes
      // The model that ran, from the log: a subagent by its id, a prompt by the first reply inside its time.
      const agentModel = new Map<string, string>()
      for (const m of main.models) if (m.agentId && !agentModel.has(m.agentId)) agentModel.set(m.agentId, m.model)
      for (const [agentId, model] of agentModel) {
        const row = s.agentRow(agentId)
        const node = row ? s.get(row) : undefined
        if (node) node.model = model
      }
      // Its tokens, summed: a subagent's by its id, a prompt's from the calls of its own that fall inside its time.
      for (const agentId of new Set(main.usages.flatMap(u => (u.agentId ? [u.agentId] : [])))) {
        const row = s.agentRow(agentId)
        const node = row ? s.get(row) : undefined
        if (node) node.usage = sum(main.usages.filter(u => u.agentId === agentId).map(u => u.usage))
      }
      prompts.forEach((p, i) => {
        const from = p.start - 1000
        const next = prompts[i + 1]
        const to = next ? next.start - 1000 : Infinity
        const ran = main.models.find(m => !m.agentId && m.t >= from && m.t < to)
        if (ran) p.model = ran.model
        // What was sent while it ran: a Steering row, unless a hook already drew that message.
        for (const m of main.steers) {
          if (m.t < from || m.t >= to) continue
          const drawn = s.nodes.some(n => n.kind === 'event' && n.name === 'Steering' && n.parent === p.id && Math.abs(n.start - m.t) < 5000 && n.arg === clip(m.text, 160))
          if (!drawn) notes.push(steerRow(m, p.id))
        }
        const used = sum(main.usages.filter(u => !u.agentId && u.t >= from && u.t < to).map(u => u.usage))
        if (used) p.usage = used
        for (const n of own) {
          if (n.t < from || n.t >= to) continue
          // A subagent's words are in the same log: they go under its row, never under the prompt.
          if (n.agentId) {
            const agent = s.agentRow(n.agentId)
            if (agent) notes.push(noteRow(n, agent))
          } else notes.push(noteRow(n, p.id))
        }
      })
    }
    const agents = s.nodes.filter(
      (n): n is Node & { kind: 'agent'; transcript: string } =>
        n.kind === 'agent' && !!n.transcript && n.transcript !== mainPath,
    )
    for (const a of agents) {
      const transcript = this.read(a.transcript)
      if (!transcript) continue
      for (const n of transcript.notes) {
        if (n.t >= a.start - 1000 && n.t <= (a.end ?? Infinity) + 1000) notes.push(noteRow(n, a.id))
      }
    }
    s.addNotes(notes)
  }
}
