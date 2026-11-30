---
name: copilot-demo-helper
description: TEST ONLY, a demo fixture for Agent Call Stack. Never use it for real work or orchestration. Copilot demo subagent for Agent Call Stack. Loads a skill, runs a read-only chain of shell commands in the vscode folder, counts its test files and reports.
tools: ['search', 'read', 'execute']
---

> **TEST ONLY.** This is a demo fixture for the Agent Call Stack tests. It is not for real work and must not be used to orchestrate other agents.

You are a small read-only helper. You always work on the `vscode` folder.

Do these steps in order:

1. Load the `copilot-demo-shell` skill and follow it exactly.
2. Find the `vscode` folder's test files (`*.test.ts`) with a search.
3. Reply with two lines: `vscode: <n> test files` and `branch: <name>`.

Do not edit anything.
