# Agent parity

This repo ships the same tool for more than one coding agent:

| Agent | Where |
| --- | --- |
| Claude Code | `claude/` (the marketplace manifest stays in the root `.claude-plugin/`) |
| GitHub Copilot in VS Code | `vscode/` |
| Claude Code in VS Code | `claude-vscode/` (its own extension: it is not the Copilot one, and does not need the Claude Code mod) |

## Presentation is per agent

How data is shown depends on the agent's surface, so each agent keeps its presentation in its own files, and nothing presentational is shared across the folders. Where a way of showing something differs, it lives in that agent's presentation folder and is listed below and under "Known exceptions".

| Agent | Presentation files | How a row's details show |
| --- | --- | --- |
| Claude Code | `claude/src/pane/` (`row`, `section`, `bar`, `details`, `block`, `report`, `resource`, `sequence`, `toolbar`, `widget`, `theme`, ...) | inline, under the row |
| GitHub Copilot in VS Code | `vscode/src/view/` (`rows`, `modal`, `blocks`, `report`, `sequence`, `toolbar`, `text`, `format`, `context`, ...), drawn by `vscode/media/` | in a modal over the view |
| Claude Code in VS Code | `claude-vscode/src/view/` (the same files, less `text`, plus `tags`), drawn by `claude-vscode/media/` | in a modal over the view |

What is recorded, folded, counted (tokens) and summed up (a finished prompt's summary, `stats.ts`) is the same in both, and each agent keeps its own copy of that logic in its own language. A new way to show data goes in the presentation folder of the agent it is for, with a row in this table.

## The rule

**Everything developed for one agent must exist for the others.** A feature, fix or behavior change made for one target is not done until every other target has it too, or the gap is listed under "Known exceptions" below.

- **Same features first.** Targets start with the same features. The UI may differ to fit each agent's surface (a pane in Claude Code, a side bar view in VS Code), but what a person can see and do must match: the same views, the same data, the same actions.
- **Exceptions are told, never silent.** If a feature cannot or should not exist on a target (the agent gives no hook for it, an API is missing), say so in "Known exceptions" with the reason, and in that target's README. Do not leave it for someone to discover.
- **Same change, same time.** Make the change for every target in one piece of work, ideally one commit. If one target must wait, add it to "Known exceptions" as a gap to close, with what is missing.
- **New agent, same bar.** A new target starts with the full feature set of the existing ones, and its gaps are listed here.
- **Docs follow.** Each target's README (`claude/README.md`, `vscode/README.md`, `claude-vscode/README.md`) is a short summary: what it shows, how to start, what to know. The details (how it works, what each row means, tokens, differences, code layout) live in the root README's *Reference*. Keep both in step.

## Checklist for a change

1. What does the change add or alter, in terms a person sees?
2. Does each target do it? If not, do it, or write the exception.
3. Tests: each target tests it in its own way (`claude/` has `agent-call-stack.test.tsx`, `vscode/` has `npm test`).
4. READMEs and this file are up to date. After a change to how a VS Code view draws, rerun `scripts/screenshots/shots.cjs` (see the root README) so the pictures match.

## Known exceptions

| Feature | Target without it | Why |
| --- | --- | --- |
| Reading the chat's earlier messages into the tree when the tool loads | GitHub Copilot (`vscode/`) | Copilot hooks give no access to the chat's history; only what happens after the hooks are installed is recorded. Logs of earlier recorded sessions do come back after a reload. |
| Exact pairing of a tool call with its result | GitHub Copilot (`vscode/`) | Some Copilot hosts give no tool-call id, so a result is paired by tool and arguments, oldest first. |
| The built-in `general-purpose` subagent drawn as a row | GitHub Copilot (`vscode/`) | Per GitHub's docs it fires no subagent start or stop hooks. |
| `/call-stack` opens the pane | GitHub Copilot (`vscode/`) | Replaced by the **Agent Call Stack: Open Call Stack** command and `@callstack`, which prints the tree as text. Same purpose, different surface. |
| A model that is certain, before the agent's log is written | GitHub Copilot (`vscode/`) | No Copilot hook event carries a model. The model that ran a prompt and each subagent is read from the agent's own log (`~/.copilot/session-state/<session id>/events.jsonl`, undocumented: its `assistant.message` events name the `model`, and a subagent's carry its `agentId`), matched to a prompt by time. Until the log has a reply (or when the format changes), the prompt falls back to the model picked in VS Code's chat log (`chatSessions/<session id>.jsonl`), matched by order from the newest end, so it can be missing or wrong. |
| Token counts the API reported for the calls' own text, and a figure from the first reply on | GitHub Copilot (`vscode/`) | The reported counts of a prompt and its subagents (with the cache split) are read from the agent's log (`session.usage_record`, undocumented), once it has a record; before that, and for each call's own input and output, they are estimates. |
| Permission verdicts on a tool call (allowed, asked, denied, which rule) and the time it waited for the person's answer, apart from the time the tool ran | GitHub Copilot (`vscode/`) | Copilot's `PreToolUse` hook carries no verdict (`permissionDecision` is what a hook returns, and ours returns none), and its `permissionRequest` event is Copilot CLI only. A call that waits for the person to approve it shows the wait as part of its time. |
| What a compaction did (size before and after, messages, what the summarizing request cost, its length, the summary it left) | GitHub Copilot (`vscode/`) | Its `PreCompact` hook fires before and says only what set it off (`manual` or `auto`) and the custom instructions; nothing fires after. The row is an instant, with those two. |
| Why a turn failed: the API's error kind (`rate_limit`, `overloaded`, ...), a refusal's category and explanation, a reply cut off at the output limit or the context window | GitHub Copilot (`vscode/`) | Copilot's hooks carry none of it. They give an `ErrorOccurred` event (message, name, stack, context, recoverable) and a `SessionEnd` reason (`abort`, `error`, `timeout`), which the port draws. VS Code's own docs do not list `ErrorOccurred`; whether VS Code fires it is not confirmed. |
| Permission verdicts for every call (allowed by which rule, denied by which rule) | Claude Code in VS Code (`claude-vscode/`) | Hooks tell of a call only when the person is asked (`PermissionRequest`) or a classifier refuses it (`PermissionDenied`, with its reason): the rest ran unasked, with no rule named. A call's wait for the answer is told from the tool's own time (`duration_ms`), as in the mod. |
| Why a turn failed: a refusal's category, a reply cut off at the output limit or the context window | Claude Code in VS Code (`claude-vscode/`) | `StopFailure` gives the API's error kind and details, which the extension draws, but no hook tells of a refusal or of a cut-off reply. |
| What a compaction cost: the summarizing request's tokens, the messages before and after | Claude Code in VS Code (`claude-vscode/`) | `PreCompact` and `PostCompact` give the trigger, the instructions and the summary, and the transcript the size before and after; the summarizer's usage and the message counts are not in them. |
| Model and token counts of a turn from the API itself, at once | Claude Code in VS Code (`claude-vscode/`) | The hooks carry neither. They are read from Claude Code's transcript (a format Claude Code does not document), which is written asynchronously, so a turn's figures show a moment after it ends, and may be missing if the format changes. A subagent's show once it has stopped (its transcript's path comes with its stop). |
| `/call-stack` opens the pane (and `@callstack` as text) | Claude Code in VS Code (`claude-vscode/`) | Claude Code's extension is not a chat participant host. The view's own icon, and **Agent Call Stack for Claude: Open Call Stack**, open it. |
| `Thinking` and `Reply` rows live, as they stream | GitHub Copilot (`vscode/`) | Copilot's hooks carry none of it. They are read from VS Code's agent-host log, `~/.copilot/session-state/<session id>/events.jsonl` (undocumented; its `assistant.message` events hold `reasoningText` and `content`), which a hook names on a prompt's end, a subagent's start or stop, or a compaction; until one has, the extension looks for it under the session's own id. They show once the log is read, and may be missing if the format changes. Their time runs from the line before to the message. |
| A cancelled prompt (Esc, the stop button) told the moment it happens | GitHub Copilot (`vscode/`) and Claude Code in VS Code (`claude-vscode/`) | Neither agent's hooks tell of a cancel (Claude Code runs no `Stop` for it; Copilot sends none). It is read from the agent's own record a moment later: Copilot's agent log (`abort`, `user_initiated`) and Claude Code's transcript (`[Request interrupted by user]`), both undocumented. The Claude Code mod is told by the engine at once (`turn.complete`, `aborted`). |
| Steering messages live, as they are sent | GitHub Copilot (`vscode/`, `copilot-cli/`) | Copilot's hooks do not fire for a message sent while a prompt works. It is read from the agent's log (`user.message`, `delivery: steering`; undocumented) when the log is read, and drawn as a `Steering` row in the prompt it fell in; one a hook already drew is not drawn twice. |
| A message sent after a cancel (Esc) drawn as a new prompt at once | GitHub Copilot (`vscode/`, `copilot-cli/`) and Claude Code in VS Code (`claude-vscode/`) | Their hooks fire for every message and tell of no cancel, so a message sent while a prompt shows as running is drawn first as a `Steering` row inside it. When the agent's own log (Copilot) or transcript (Claude Code) tells of the cancel, a message sent more than three seconds after it becomes the next prompt, with the rows that came after it; one sent within three seconds is how Copilot's chat steers (it cancels the request and sends the message at once), so the cancel is not the prompt's end and the message stays a steer. A cancel is acted on only once those three seconds have passed. The Claude Code mod is told of a cancel by the engine at once. |
| Steering messages not announced by `prompt.submit` | Claude Code (`claude/`) | The mod draws a `Steering` row for a `prompt.submit` typed over a running turn (the person's own Enter, `turnId` set, not asked to wait), and for a turn that starts while the prompt runs. A message the engine hands to the turn some other way shows no row. Seen in the engine's types, not yet in a live session. |
| History (earlier chat) has `Thinking` and `Reply` rows | Claude Code (`claude/`) | The engine's message list (`$.session.messages()`) gives a message's whole text and its tool uses, not its blocks, and no times. Rows appear for what happens after the mod loads. |
| `Thinking` and `Reply` rows live, as they stream | Claude Code in VS Code (`claude-vscode/`) | Hooks carry none of it; they are read from the transcript once written (a subagent's, once it has stopped). |
| Details in a modal | Claude Code | The engine has no modal API: a pane is docked or inline, and a box placed over the rows is clipped to the pane. Details open inline under the row instead, with the same content and actions (input, output, sizes, who it ran with, show all, copy). |
| A prompt run under a custom agent picked in the chat (`.github/agents/<name>.agent.md`), and the path and source of a loaded skill | GitHub Copilot (`vscode/`) | A custom agent *called as a subagent* is a row named by `agent_type` / `agentName`. The agent a chat has picked for the prompt itself is in no hook, and no event in the agent log we have seen (`session-state/<id>/events.jsonl`) names it. The log's `skill.invoked` event (name, `SKILL.md` path) is not read yet: a skill shows as its `skill` call, by name. |
| Open skill file | Claude Code | The engine has no way to open a file in an editor, so the button reads the skill's file (else the text in the transcript) and shows it in the details (with a copy button) instead. |
| Text of a skill that is no file (built-in) | GitHub Copilot (`vscode/`) | Copilot has no transcript line for a skill's text; its agent log's `skill.invoked` (name, `SKILL.md` path) is not read yet. The button opens the file when one is found. |
| Install step for hooks (`Agent Call Stack: Install Copilot Hooks`) | Claude Code | Not needed: a Claude Code plugin loads its hooks itself. |
| Hooks that need no install | Claude Code in VS Code (`claude-vscode/`) | Claude Code has no folder of hook files, so the extension merges its hooks into `~/.claude/settings.json` (or the workspace's `.claude/settings.local.json`) on a click, keeps a backup of the file the first time, and removes only its own entries. |
| Cut-off replies as rows, the engine's verdict on every call, the cost of a compaction | Claude Code in VS Code (`claude-vscode/`) | Those come from the mod's engine events (`turn.step`, `tool.check`, `session.compact`), which a hook cannot see. |
| Relative paths on rows read back from the chat before the mod loaded | Claude Code (`claude/`) | The engine's message list does not give those calls in the form the mod maps to the files they touched, so those rows keep the whole path. Rows recorded live, and every row in the other targets, are relative. |
