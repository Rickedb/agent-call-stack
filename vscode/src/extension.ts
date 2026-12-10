import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { ChatModelReader } from './chatmodels'
import { collapseOlder } from './collapse'
import { hookFile, installHookFile, installRecorder, refreshHookFile, removeHookFile, runtime, withLauncher, type Runtime } from './hooks'
import type { Session } from './model'
import { isSkill, skillOf } from './names'
import { foldableIds, isRunning, renderBody, renderText, summaryMarkdown } from './render'
import { baseOf, findSkillFile, type SkillIo } from './skillfile'
import { EventStore } from './store'
import { TranscriptReader } from './transcript'

const VIEW = 'agentCallStack.view'
const dataDir = () => process.env.AGENT_CALL_STACK_DIR || path.join(os.homedir(), '.copilot', 'agent-call-stack')

/** What finding a skill's file asks of the machine, from Node's `fs`. */
const nodeIo: SkillIo = {
  exists: p => fs.promises.access(p).then(() => true, () => false),
  list: d => fs.promises.readdir(d).catch(() => []),
}
const workspaceFolders = () => (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath)

const hasPrompt = (s: Session) => s.nodes.some(n => n.kind === 'prompt')

const toggle = <T>(set: Set<T>, v: T) => void (set.has(v) ? set.delete(v) : set.add(v))

const hooksInstalled = () =>
  [hookFile('user'), ...workspaceFolders().map(w => hookFile('workspace', w))].some(
    f => !!f && fs.existsSync(f),
  )

class CallStackView implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView
  private timer?: NodeJS.Timeout
  private mode: 'tree' | 'waterfall'
  private selected = ''
  private picked = ''
  private folded = new Set<string>()
  private shown = new Set<string>()
  /** The prompts whose summary is collapsed to its header. */
  private shut = new Set<string>()
  /** The prompts already seen, so that only a new one folds the rest. */
  private seen = new Set<string>()
  private transcripts = new TranscriptReader()

  constructor(
    private ctx: vscode.ExtensionContext,
    private store: EventStore,
  ) {
    // A mode saved by an earlier version (the Touched view, now gone) is not one of the two.
    const saved = ctx.globalState.get<string>('mode')
    this.mode =
      saved === 'tree' || saved === 'waterfall'
        ? saved
        : vscode.workspace.getConfiguration('agentCallStack').get<string>('defaultView') === 'tree'
          ? 'tree'
          : 'waterfall'
    // A new prompt folds the ones before it; what history there is, folds but the latest.
    collapseOlder(store.model.sessions.values(), this.seen, this.folded)
    ctx.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('chat.useHooks')) this.render()
      }),
      store.onChange(() => {
        collapseOlder(store.model.sessions.values(), this.seen, this.folded)
        this.render()
      }),
    )
  }

  /** Reads the model of each prompt from VS Code's own chat logs, which the hooks do not carry. */
  private models = new ChatModelReader(() => {
    const dirs: string[] = []
    // The workspace's storage folder is `<workspaceStorage>/<hash>/<extension id>`; the chats sit beside it.
    if (this.ctx.storageUri) dirs.push(path.join(path.dirname(this.ctx.storageUri.fsPath), 'chatSessions'))
    // A window with no folder keeps its chats beside the extensions' global storage.
    dirs.push(path.join(path.dirname(this.ctx.globalStorageUri.fsPath), 'emptyWindowChatSessions'))
    return dirs
  })

  /** The session drawn: the one picked, else the newest of this workspace. */
  current(): Session | undefined {
    const list = this.store.model.list(workspaceFolders())
    // By default the newest one that has a prompt: one that only started has nothing to show.
    const s = (this.picked && list.find(s => s.id === this.picked)) || list.find(hasPrompt) || list[0]
    this.models.apply(s)
    this.transcripts.apply(s)
    return s
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media')
    view.webview.options = { enableScripts: true, localResourceRoots: [media] }
    const nonce = crypto.randomBytes(16).toString('base64')
    const uri = (f: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, f))
    view.webview.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri('style.css')}">
<title>Agent Call Stack</title></head>
<body><div id="root"></div><script nonce="${nonce}" src="${uri('main.js')}"></script></body></html>`

    view.webview.onDidReceiveMessage(m => void this.onMessage(m))
    view.onDidChangeVisibility(() => this.render())

    // Running bars grow with the clock: redraw once a second while any runs.
    this.timer = setInterval(() => {
      if (isRunning(this.current())) this.render(true)
    }, 1000)
    view.onDidDispose(() => {
      if (this.timer) clearInterval(this.timer)
      this.view = undefined
    })
    this.render()
  }

  render(tick = false): void {
    const view = this.view
    if (!view?.visible) return
    const list = this.store.model.list(workspaceFolders())
    const html = renderBody(this.current(), {
      mode: this.mode,
      selected: this.selected,
      folded: this.folded,
      shown: this.shown,
      shut: this.shut,
      now: Date.now(),
      hooksInstalled: hooksInstalled(),
      hooksOff: vscode.workspace.getConfiguration('chat').get<boolean>('useHooks') === false,
      hasWorkspace: workspaceFolders().length > 0,
      // Sessions with no prompt are noise, unless it is the one picked.
      sessions: list.filter(s => hasPrompt(s) || s.id === this.picked).map(s => ({ id: s.id, label: s.label })),
      picked: this.picked,
    })
    void view.webview.postMessage({ type: 'render', html, tick })
  }

  private async onMessage(m: { act: string; id?: string; which?: 'input' | 'output'; v?: string }) {
    const s = this.current()
    const node = m.id ? s?.get(m.id) : undefined
    switch (m.act) {
      case 'ready':
        break
      case 'mode':
        this.mode = m.v === 'tree' ? 'tree' : 'waterfall'
        void this.ctx.globalState.update('mode', this.mode)
        break
      case 'select':
        this.selected = this.selected === m.id ? '' : (m.id ?? '')
        break
      case 'close':
        this.selected = ''
        break
      case 'fold':
        if (m.id) toggle(this.folded, m.id)
        break
      case 'foldAll': {
        const ids = foldableIds(s)
        this.folded = ids.every(id => this.folded.has(id)) ? new Set() : new Set(ids)
        break
      }
      case 'shut':
        if (m.id) toggle(this.shut, m.id)
        break
      case 'more':
        if (m.id && m.which) toggle(this.shown, `${m.id}:${m.which}`)
        break
      case 'pick':
        this.picked = m.v ?? ''
        this.selected = ''
        break
      case 'install':
        await vscode.commands.executeCommand('agentCallStack.installHooks')
        break
      case 'installUser':
        await vscode.commands.executeCommand('agentCallStack.installHooks', 'user')
        break
      case 'installWorkspace':
        await vscode.commands.executeCommand('agentCallStack.installHooks', 'workspace')
        break
      case 'openSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'chat.useHooks')
        break
      case 'copySummary': {
        const md = summaryMarkdown(s, m.id ?? '', Date.now())
        if (md) {
          await vscode.env.clipboard.writeText(md)
          void vscode.window.setStatusBarMessage('Agent Call Stack: summary copied as markdown', 2000)
        }
        return
      }
      case 'openSkill': {
        if (!node || !isSkill(node)) return
        const file = await findSkillFile(skillOf(node), {
          io: nodeIo,
          cwd: s?.cwd ?? workspaceFolders()[0],
          home: os.homedir(),
          base: baseOf(node.output),
        })
        if (!file) {
          void vscode.window.showInformationMessage(`Agent Call Stack: no file found for the skill "${skillOf(node)}" (it may be built into the agent).`)
          return
        }
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: true })
        return
      }
      case 'copyTranscript': {
        if (!node?.transcript) return
        await vscode.env.clipboard.writeText(node.transcript)
        void vscode.window.setStatusBarMessage('Agent Call Stack: transcript path copied', 2000)
        return
      }
      case 'copy':
      case 'copyPath': {
        if (!node || !m.which) break
        const file = m.which === 'input' ? node.inputFile : node.outputFile
        let text = (m.which === 'input' ? node.input : node.output) ?? ''
        if (m.act === 'copyPath') text = file ?? ''
        // The whole text: from its file when the log kept only a cut.
        else if (file) text = await fs.promises.readFile(file, 'utf8').catch(() => text)
        await vscode.env.clipboard.writeText(text)
        void vscode.window.setStatusBarMessage('Agent Call Stack: copied', 2000)
        // Nothing changed on screen but the icon, which the page flips itself: no redraw.
        return
      }
    }
    this.render()
  }
}

export function activate(ctx: vscode.ExtensionContext): void {
  const store = new EventStore(dataDir())
  store.start()
  ctx.subscriptions.push({ dispose: () => store.stop() })

  const provider = new CallStackView(ctx, store)
  const recorderSource = ctx.asAbsolutePath(path.join('out', 'record.js'))
  // What the hooks run the recorder with: node, or VS Code itself as node when the setting is on.
  const node = (recorder: string): Runtime => withLauncher(runtime(vscode.workspace.getConfiguration('agentCallStack').get<boolean>('useElectronAsNode') === true), recorder, dataDir())

  // The recorder the hooks run is a copy; keep it as new as the extension.
  if (hooksInstalled()) {
    try {
      const recorder = installRecorder(recorderSource, dataDir())
      // ...and the hook files list every event it records.
      for (const f of [hookFile('user'), ...workspaceFolders().map(w => hookFile('workspace', w))]) {
        if (f) refreshHookFile(f, recorder, node(recorder))
      }
    } catch {
      // The copy there keeps working.
    }
  }

  type Scope = 'user' | 'workspace'
  const askScope = async (folder: string | undefined): Promise<Scope | undefined> => {
    const pick = await vscode.window.showQuickPick(
      [
        { label: 'All workspaces', description: '~/.copilot/hooks', scope: 'user' as Scope },
        ...(folder
          ? [
              {
                label: 'This workspace',
                description: '.github/hooks (holds an absolute path to your machine: do not commit it)',
                scope: 'workspace' as Scope,
              },
            ]
          : []),
      ],
      { title: 'Where should the call stack hooks be installed?' },
    )
    return pick?.scope
  }

  // The panel's buttons say where; from the command palette or the view's menu nothing does, so it asks.
  const installHooks = async (asked?: unknown) => {
    const folder = workspaceFolders()[0]
    const given: Scope | undefined = asked === 'user' || asked === 'workspace' ? asked : undefined
    if (given === 'workspace' && !folder) {
      void vscode.window.showErrorMessage('Agent Call Stack: open a folder to install the hooks for this workspace.')
      return
    }
    const scope = given ?? (await askScope(folder))
    const pick = scope ? { scope } : undefined
    if (!pick) return
    const file = hookFile(pick.scope, folder)
    if (!file) return
    try {
      const recorder = installRecorder(recorderSource, dataDir())
      installHookFile(file, recorder, node(recorder))
    } catch (err) {
      void vscode.window.showErrorMessage(`Agent Call Stack: could not install hooks: ${String(err)}`)
      return
    }

    // The same hooks twice would record every call twice.
    const other = hookFile(pick.scope === 'user' ? 'workspace' : 'user', folder)
    if (other && fs.existsSync(other)) {
      const answer = await vscode.window.showWarningMessage(
        `Agent Call Stack hooks are also installed in ${other}. Both would run and record every call twice.`,
        'Remove it',
      )
      if (answer === 'Remove it') removeHookFile(other)
    }
    void vscode.window.showInformationMessage(
      `Agent Call Stack hooks installed in ${file}. Start a new Copilot agent chat. If nothing shows up, check that agent hooks are enabled in VS Code (setting chat.useHooks) and that node is installed.`,
    )
    provider.render()
  }

  const uninstallHooks = () => {
    const files = [hookFile('user'), ...workspaceFolders().map(w => hookFile('workspace', w))]
    const removed = files.filter((f): f is string => !!f && removeHookFile(f))
    void vscode.window.showInformationMessage(
      removed.length ? `Agent Call Stack hooks removed: ${removed.join(', ')}` : 'No call stack hooks were installed.',
    )
    provider.render()
  }

  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('agentCallStack.open', () => vscode.commands.executeCommand(`${VIEW}.focus`)),
    vscode.commands.registerCommand('agentCallStack.installHooks', installHooks),
    vscode.commands.registerCommand('agentCallStack.uninstallHooks', uninstallHooks),
    vscode.commands.registerCommand('agentCallStack.clear', () => {
      store.clear(store.model.list(workspaceFolders()).map(s => s.id))
    }),
  )

  // Not set up: say so once, with the button, rather than leave it to the command palette.
  const PROMPTED = 'hooksPromptDismissed'
  if (!hooksInstalled() && !ctx.globalState.get<boolean>(PROMPTED)) {
    void vscode.window
      .showInformationMessage(
        'Agent Call Stack needs the Copilot hooks installed to record what the agent does.',
        'Install hooks',
        "Don't ask again",
      )
      .then(answer => {
        if (answer === 'Install hooks') void vscode.commands.executeCommand('agentCallStack.installHooks')
        if (answer === "Don't ask again") void ctx.globalState.update(PROMPTED, true)
      })
  }

  // `@callstack` in the chat: the tree as text, the counterpart of the original's `/call-stack`.
  if (vscode.chat?.createChatParticipant) {
    const participant = vscode.chat.createChatParticipant('agent-call-stack.callstack', async (_req, _chat, stream) => {
      stream.markdown('```text\n' + renderText(provider.current(), Date.now()) + '\n```')
      stream.button({ command: 'agentCallStack.open', title: 'Open the call stack pane' })
    })
    participant.iconPath = new vscode.ThemeIcon('type-hierarchy')
    ctx.subscriptions.push(participant)
  }
}

export function deactivate(): void {}
