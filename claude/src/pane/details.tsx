import type { EngineInterface } from 'claude-code'

import type { Node } from '../../types'
import { dur, modelName, tokExact, tokText } from '../format'
import { modelOf } from '../stats'
import { baseOf, findSkillFile, type SkillIo } from '../skillfile'
import { isSkill, skillOf } from '../names'
import { clearSelected, updateNodes } from '../state'
import { block } from './block'
import type { Pane } from './context'
import { sequence } from './sequence'
import { compactLine, permLine } from './tags'
import { mark, tint } from './theme'

// What finding a skill's file asks of the machine, from the engine's own file system.
const engineIo = ($: EngineInterface): SkillIo => ({
  exists: p => $.fs.exists(p).catch(() => false),
  list: d => $.fs.list(d).then(es => es.map(e => e.name), () => []),
})

// Looks for the file a skill was loaded from and keeps it, with its text, on the row. The engine has no way to open a
// file in an editor, so the text shows in the details; none found keeps an empty path, which says so.
async function openSkill($: EngineInterface, n: Node) {
  const [cwd, home] = await Promise.all([$.session.cwd().catch(() => undefined), $.env.get('HOME').catch(() => undefined)])
  const file = await findSkillFile(skillOf(n), { io: engineIo($), cwd: cwd || undefined, home: home || undefined, base: baseOf(n.output) })
  const text = file ? await $.fs.read(file).catch(() => undefined) : undefined
  await updateNodes($, list =>
    list.map(x => (x.id === n.id ? { ...x, skillFile: file && typeof text === 'string' ? file : '', skillText: typeof text === 'string' ? text : '' } : x)),
  )
}

// What opens under a row: its state, timing, sizes, and its input and output.
export function details($: EngineInterface, c: Pane, n: Node, t0: number, t1: number) {
  const { Box, Text, Button } = c.els
  const model = modelOf(c.list, n)
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tint(n)}
      paddingX={1}
      marginLeft={c.gutter}
      marginY={1}
      gap={1}
    >
      <Box flexDirection="column">
        <Text>
          <Text color={tint(n)} bold>
            {mark(n)} {n.status === 'run' ? 'Running' : n.status === 'ok' ? 'Done' : 'Failed'}
          </Text>
          <Text dimColor> · {n.kind}</Text>
        </Text>
        {n.hist ? (
          <Text dimColor>
            From earlier in the chat{n.ms !== undefined ? ` · took ${dur(n.ms)}` : ' · timing was not recorded'}
          </Text>
        ) : (
          <Text dimColor>
            started +{dur(n.start - t0)} · took {dur(c.span(n))} ·{' '}
            {Math.min(100, Math.round((c.span(n) / t1) * 100))}% of prompt
          </Text>
        )}
        <Text dimColor>
          {n.kind === 'note'
            ? `${n.name === 'Thinking' ? "the model's thinking" : 'what the model wrote'} between calls · ${tokText(n, 'output')}`
            : `input ${tokText(n, 'input')} · output ${tokText(n, 'output')}`}
        </Text>
        {n.kind === 'event' && n.name === 'Steering' ? <Text dimColor>you sent this while the prompt was running, to steer it</Text> : null}
        {n.usage ? (
          <Text dimColor>
            {`reported in ${tokExact(n.usage.input + n.usage.cacheRead + n.usage.cacheWrite)} (${tokExact(n.usage.cacheRead)} cached) · out ${tokExact(n.usage.output)} ${n.kind === 'prompt' ? '· subagents not included' : ''}`.trim()}
          </Text>
        ) : null}
        {model && n.kind !== 'event' ? <Text dimColor>{`${n.model ? 'model' : 'called by'} ${modelName(model)}`}</Text> : null}
        {n.why ? <Text color="error">{`why: ${n.why}`}</Text> : null}
        {n.perm ? <Text dimColor>{permLine(n.perm)}</Text> : null}
        {n.compact ? <Text dimColor>{compactLine(n.compact)}</Text> : null}
      </Box>
      {n.transcript ? (
        <Box gap={1}>
          <Box flexShrink={1} overflow="hidden">
            <Text dimColor wrap="truncate-start">{`transcript ${n.transcript}`}</Text>
          </Box>
          <Button
            key={`copy-transcript:${n.id}`}
            plain
            onPress={p => void $.ui.copy({ text: n.transcript ?? '', surface: p.surface })}
          >
            Copy transcript path
          </Button>
        </Box>
      ) : null}
      {isSkill(n) && skillOf(n) ? (
        <Box gap={1}>
          {n.skillFile ? (
            <>
              <Box flexShrink={1} overflow="hidden">
                <Text dimColor wrap="truncate-start">{`skill file ${n.skillFile}`}</Text>
              </Box>
              <Button key={`copy-skill:${n.id}`} plain onPress={p => void $.ui.copy({ text: n.skillFile ?? '', surface: p.surface })}>
                Copy skill path
              </Button>
            </>
          ) : n.skillFile === '' ? (
            <Text dimColor>no file found for this skill (it may be built into Claude Code)</Text>
          ) : (
            <Button key={`open-skill:${n.id}`} plain onPress={() => void openSkill($, n)}>
              Open skill file
            </Button>
          )}
        </Box>
      ) : null}
      {n.skillText ? block($, c, n, 'skill') : null}
      {sequence(c, n)}
      {block($, c, n, 'input')}
      {block($, c, n, 'output')}
      <Button key="close" role="dismiss" onPress={() => void clearSelected($)}>
        Close
      </Button>
    </Box>
  )
}
