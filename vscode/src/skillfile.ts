/** What finding a skill's file needs from the machine, so that each agent can give its own: Node's `fs`, or the engine's. */
export type SkillIo = {
  exists: (path: string) => Promise<boolean>
  /** The names in a folder; none when it is missing. */
  list: (dir: string) => Promise<string[]>
}

// The folders skills live in, under a project and under the home folder, across the agents that read them.
const SKILL_DIRS = ['.claude/skills', '.github/skills', '.agents/skills', '.copilot/skills']
const COMMAND_DIRS = ['.claude/commands']
// Where Claude Code keeps the plugins it installed, under the home folder.
const PLUGIN_DIRS = ['.claude/plugins/cache', '.claude/plugins/marketplaces']
const PLUGIN_DEPTH = 7
const SKIP = new Set(['node_modules', '.git'])

const slash = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')

/** The folders from `cwd` up to the root: a skill of a project may be kept above the folder the session runs in. */
const ancestors = (cwd: string): string[] => {
  const out: string[] = []
  let dir = slash(cwd)
  while (dir) {
    out.push(dir)
    const up = dir.slice(0, dir.lastIndexOf('/'))
    if (up === dir) break
    dir = up
  }
  return out
}

/** `plugin:skill` is a plugin's skill; a plain name is a skill of the project or of the person. */
export const splitSkill = (name: string): { plugin: string; skill: string } => {
  const i = name.indexOf(':')
  return i > 0 ? { plugin: name.slice(0, i), skill: name.slice(i + 1) } : { plugin: '', skill: name }
}

// A folder named for the plugin, then `skills/<skill>/SKILL.md` or `commands/<skill>.md` under it.
async function inPlugins(io: SkillIo, home: string, plugin: string, skill: string): Promise<string | undefined> {
  const found: string[] = []
  const walk = async (dir: string, depth: number, inside: boolean): Promise<void> => {
    if (depth > PLUGIN_DEPTH) return
    const names = await io.list(dir)
    if (names.includes('skills') && inside) {
      const file = `${dir}/skills/${skill}/SKILL.md`
      if (await io.exists(file)) found.push(file)
    }
    if (names.includes('commands') && inside) {
      const file = `${dir}/commands/${skill.replace(/:/g, '/')}.md`
      if (await io.exists(file)) found.push(file)
    }
    for (const name of names) {
      if (SKIP.has(name) || name.startsWith('.')) continue
      await walk(`${dir}/${name}`, depth + 1, inside || !plugin || name === plugin)
    }
  }
  for (const d of PLUGIN_DIRS) await walk(`${home}/${d}`, 0, false)
  // Several versions of a plugin may be kept: the last by name is the newest.
  return found.sort().pop()
}

/**
 * The file a skill was loaded from, looked for where the agents keep skills: the project's folders (and those above it),
 * the person's own, then the installed plugins for a `plugin:skill`. Undefined when none has it (a skill the agent has built in).
 * `base` is the folder the agent said it loaded the skill from, when its result says so.
 */
export async function findSkillFile(
  name: string,
  where: { io: SkillIo; cwd?: string; home?: string; base?: string },
): Promise<string | undefined> {
  const { io, cwd, home, base } = where
  const { plugin, skill } = splitSkill(name.trim())
  if (!skill || /[\\]|\.\./.test(skill)) return undefined
  if (base && (await io.exists(`${slash(base)}/SKILL.md`))) return `${slash(base)}/SKILL.md`
  // `a:b` is a plugin's skill, or a command kept in a folder `a` of the project's commands.
  const roots = [...(cwd ? ancestors(cwd) : []), ...(home ? [slash(home)] : [])]
  for (const root of roots) {
    if (!plugin) {
      for (const d of SKILL_DIRS) {
        const file = `${root}/${d}/${skill}/SKILL.md`
        if (await io.exists(file)) return file
      }
    }
    for (const d of COMMAND_DIRS) {
      const file = `${root}/${d}/${name.trim().replace(/:/g, '/')}.md`
      if (await io.exists(file)) return file
    }
  }
  return home ? inPlugins(io, slash(home), plugin, skill) : undefined
}

/** The folder a skill's result says it was loaded from (`Base directory for this skill: ...`). */
export const baseOf = (output: string | undefined): string | undefined =>
  /Base directory for this skill:\s*(\S[^\n]*)/i.exec(output ?? '')?.[1]?.trim()

/** What Claude Code gave the model when it loaded a skill: the folder it came from (none for a built-in) and the skill's text. */
export type Expansion = { base?: string; text: string }

const HEAD = /^Base directory for this skill:\s*(\S[^\n]*)\n+/i

/**
 * The skill a call loaded, as its transcript holds it: the line after the call's result is a message the
 * agent wrote for the skill (it carries the call's id as `sourceToolUseID`), and its text is the skill's,
 * under a `Base directory for this skill:` line when the skill is a file. The transcript is Claude Code's own
 * format and not documented, so a line that does not fit is skipped. `text` may start or end half way through a line.
 */
export function expansionIn(text: string, toolUseId: string): Expansion | undefined {
  const key = `"sourceToolUseID":"${toolUseId}"`
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + key.length)) {
    const from = text.lastIndexOf('\n', at) + 1
    const nl = text.indexOf('\n', at)
    // A line the text cuts is whole in another read.
    if ((from === 0 && !text.startsWith('{')) || nl < 0) continue
    try {
      const content = (JSON.parse(text.slice(from, nl)) as { message?: { content?: unknown } }).message?.content
      const body = typeof content === 'string' ? content : Array.isArray(content) ? content.map(b => (b as { text?: unknown })?.text).filter(t => typeof t === 'string').join('\n') : ''
      if (!body) continue
      const head = HEAD.exec(body)
      return head ? { base: head[1]!.trim(), text: body.slice(head[0].length) } : { text: body }
    } catch {
      // Not a line of the shape: go on.
    }
  }
  return undefined
}
