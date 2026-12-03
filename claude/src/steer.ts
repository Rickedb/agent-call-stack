/** What a `prompt.submit` carries that tells a steer from any other prompt. */
export type Submitted = {
  text: string
  turnId?: string
  wait: boolean
  isMeta?: true
  command?: unknown
  origin: { kind: string }
}

/**
 * Whether a prompt is the person's message sent over a running turn with a plain Enter, to steer it: the
 * engine hands it to the turn, and it starts no turn of its own. One the person asked to wait has its own turn
 * (a prompt), and so do a notification, a peer's message, a plugin's or a command.
 */
export const isSteer = (e: Submitted): boolean =>
  !!e.turnId && !e.wait && !e.isMeta && !e.command && (e.origin.kind === 'composer' || e.origin.kind === 'bridge') && e.text.trim() !== ''
