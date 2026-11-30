---
name: claude-demo-shell
description: TEST ONLY, a demo fixture for Agent Call Stack. Never use it for real work or orchestration. Claude Code demo skill for Agent Call Stack. Load it before running the claude demo shell check; it says which read-only commands to run and how to report them.
---

> **TEST ONLY.** This is a demo fixture for the Agent Call Stack tests. It is not for real work and must not be used to orchestrate other agents.

# Claude demo: shell check

When this skill is loaded, run these read-only commands, each as ONE Bash call so the call tree shows a sequence:

1. `cd claude-vscode && git log --oneline -3 && git status --short | head -5`
2. `git rev-parse --abbrev-ref HEAD || echo no-branch`

Report the branch name and the number of commits shown. Do not edit anything.
