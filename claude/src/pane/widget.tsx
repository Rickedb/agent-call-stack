import type { Node } from '../../types'
import { argOf } from '../names'
import { clip, dur } from '../format'
import type { Pane } from './context'
import { mark, tint } from './theme'

// A small seat: what runs now, at a glance.
export const widget = (c: Pane) => {
  const { Box, Text } = c.els
  const last = c.prompts[c.prompts.length - 1] as Node
  const live = [last, ...c.below(last)].filter(n => n.status === 'run' && n.kind !== 'prompt')
  const inner = live[live.length - 1] ?? last
  return (
    <Box flexDirection="column">
      <Text bold color={tint(inner)}>
        {mark(inner)} {clip(inner.name + (argOf(inner) ? ` ${argOf(inner)}` : ''), c.cols - 5)}
      </Text>
      <Text dimColor>
        {live.length} running · {dur(c.span(last))}
      </Text>
    </Box>
  )
}
