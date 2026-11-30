---
name: copilot-demo
description: TEST ONLY, a demo fixture for Agent Call Stack. Never use it for real work or orchestration. Demo skill for Agent Call Stack. Use it when asked to "run the copilot demo" or to count the extensions in this repo. It says how to report the counts.
---

> **TEST ONLY.** This is a demo fixture for the Agent Call Stack tests. It is not for real work and must not be used to orchestrate other agents.

# Copilot demo

When this skill is loaded, answer in exactly this shape:

1. One line per extension folder (`claude`, `vscode`, `claude-vscode`) with the number of `.ts` or `.tsx` files in its `src` folder.
2. One closing line starting with `Copilot demo skill applied:`.

Only count files. Do not edit anything.
