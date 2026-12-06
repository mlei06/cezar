# Manager Chat and Terminal Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On desktop, the manager page gets Chat | Terminal tabs that fill the main column, plus a docked plain shell in the manager's project folder. Phones keep today's terminal pop-up.

**Architecture:** Web cockpit only. A pure state module holds the per-manager tab choice and dock state in local storage. `manager-native-terminal.tsx` splits into a connection hook and a body component, which the Terminal tab renders full size and the phone pop-up keeps wrapping. The dock reuses `TerminalDrawer` with a `projectTerminalScope` pointed at the manager's project.

**Tech Stack:** React 19, TanStack Query, Tailwind v4, shadcn `Tabs`, vitest with Testing Library (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-06-manager-terminal-tabs-design.md`

## Global Constraints

- Run npm with `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:/usr/local/bin:/usr/bin:/bin`. Run vitest only through `npm test -- <path>`, from the repo root.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No server, contract or `.env.example` change.
- Phones and the Cezar shell (`isPhone() || isCezarShell()` from `@/lib/phone-app`) behave exactly as today: no tabs and no dock, with the **Manager terminal** button opening the pop-up only on tap.
- The tabs and the dock appear only when all of these hold, the same as today's button: `manager.autonomous && !manager.inactive`, `capabilities.terminal`, not `capabilities.singleProject`, and not a phone.
- Local storage keys are namespaced `cez-`, and their read and write never throw (same as `lib/sidebar-collapse.ts`).
- The docked shell is never the manager's own session. It uses the project terminal routes (`/api/v1/p/:projectId/terminal…`).
- Comments: one or two lines on why, citing the spec (repo `AGENTS.md` § Comments).

## Review Focus

1. A draft typed in the composer survives switching to Terminal and back. The chat stays mounted, only hidden. Test in Task 4.
2. A backtick typed in the composer, inside a terminal, or while a dialog or menu is open does not toggle the dock. Test in Task 5.
3. A manager whose `projects` is `'all'`, or whose project is not in `connectedProjectIds`, renders no dock and does not crash. Test in Task 2.
4. A corrupt or hand-edited local storage value falls back to the defaults. Test in Task 1.
5. Navigating from manager A to manager B shows B's own remembered tab and B's terminal, never A's. Test in Task 4.

---

### Task 1: Per-manager view state

**Files:**
- Create: `packages/web/src/routes/manager/manager-view-state.ts`
- Test: `packages/web/src/routes/manager/manager-view-state.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_DRAWER_HEIGHT` and `clampDrawerHeight` from `packages/web/src/routes/task-workspace/drawer-state.ts`.
- Produces:
  - `type ManagerTab = 'chat' | 'terminal'`
  - `interface ManagerViewState { tab?: ManagerTab; dock: { open: boolean; height: number } }`
  - `managerViewStorageKey(id: string): string`, which returns `` `cez-manager-view:${id}` ``
  - `readManagerView(id: string): ManagerViewState`
  - `writeManagerView(id: string, state: ManagerViewState): void`
  - `chooseManagerTab(input: { stored?: ManagerTab; preferChat: boolean; terminalReady: boolean }): ManagerTab`

- [ ] **Step 1: Write the failing tests**

```ts
it('defaults to no remembered tab and a closed dock at the default height', () => {
  expect(readManagerView('m1')).toEqual({ dock: { open: false, height: DEFAULT_DRAWER_HEIGHT } })
})
it('round-trips a choice per manager', () => {
  writeManagerView('m1', { tab: 'terminal', dock: { open: true, height: 300 } })
  expect(readManagerView('m1')).toEqual({ tab: 'terminal', dock: { open: true, height: 300 } })
  expect(readManagerView('m2').tab).toBeUndefined()
})
it.each(['not json', '{"tab":"files","dock":{"open":"yes","height":"huge"}}', '[]', 'null'])('falls back to defaults for %s', (raw) => {
  localStorage.setItem(managerViewStorageKey('m1'), raw)
  expect(readManagerView('m1')).toEqual({ dock: { open: false, height: DEFAULT_DRAWER_HEIGHT } })
})
it('clamps a stored height', () => {
  localStorage.setItem(managerViewStorageKey('m1'), JSON.stringify({ dock: { open: true, height: 5 } }))
  expect(readManagerView('m1').dock).toEqual({ open: true, height: MIN_DRAWER_HEIGHT })
})
it.each([
  [{ stored: 'terminal', preferChat: true, terminalReady: true }, 'chat'],
  [{ stored: 'chat', preferChat: false, terminalReady: true }, 'chat'],
  [{ stored: 'terminal', preferChat: false, terminalReady: false }, 'terminal'],
  [{ preferChat: false, terminalReady: true }, 'terminal'],
  [{ preferChat: false, terminalReady: false }, 'chat'],
] as const)('chooseManagerTab(%o) is %s', (input, tab) => {
  expect(chooseManagerTab(input)).toBe(tab)
})
```

Clear `localStorage` in `afterEach`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- packages/web/src/routes/manager/manager-view-state.test.ts`
Expected: FAIL, because the module does not exist.

- [ ] **Step 3: Implement the module**

Use the same shape as `lib/sidebar-collapse.ts`: `try`/`catch` around storage access, and keep only a valid `tab` and a boolean `open`. `chooseManagerTab` applies these rules in order: `preferChat` gives chat, then `stored` if set, then terminal if `terminalReady`, else chat.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- packages/web/src/routes/manager/manager-view-state.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/routes/manager/manager-view-state.ts packages/web/src/routes/manager/manager-view-state.test.ts
git commit -m "Remember each manager's tab and shell dock in the browser"
```

### Task 2: A project shell scope for the manager's project

**Files:**
- Modify: `packages/web/src/api/client.ts` (the project terminal functions near line 3418)
- Modify: `packages/web/src/routes/task-workspace/terminal-scope.ts:60-78`
- Modify: `packages/web/src/routes/manager/manager-view-state.ts`
- Test: `packages/web/src/routes/task-workspace/terminal-scope.test.ts` (create it if missing), `packages/web/src/routes/manager/manager-view-state.test.ts`

**Interfaces:**
- Produces:
  - The project terminal client functions gain a trailing optional `projectId = queryScope()`: `getProjectTerminal`, `createProjectTerminal`, `readProjectTerminal`, `writeProjectTerminal`, `resizeProjectTerminal`, `stopProjectTerminal` and `getProjectTerminalCommands`.
  - `projectTerminalScope(projectId)` passes `projectId` to every call. Today they go to the page's scope, which on `/manager/:id` is the boot project.
  - `managerShellProjectId(manager: Pick<ManagerSummary, 'projects' | 'connectedProjectIds'>): string | undefined`, added to `manager-view-state.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// terminal-scope.test.ts: stub fetch and record the URLs.
it('sends every project shell call to the scope it was built for', async () => {
  const scope = projectTerminalScope('beta')
  await scope.state(); await scope.create({}); await scope.write('s1', 'ls\n'); await scope.stop('s1')
  await scope.io('s1').read(0); await scope.io('s1').resize(80, 24); await scope.commands()
  expect(urls.every((url) => url.startsWith('/api/v1/p/beta/terminal'))).toBe(true)
  expect(urls).toHaveLength(7)
})
// manager-view-state.test.ts
it.each([
  [{ projects: ['beta'], connectedProjectIds: ['beta'] }, 'beta'],
  [{ projects: ['beta', 'alpha'], connectedProjectIds: ['alpha', 'beta'] }, 'beta'],
  [{ projects: ['gone'], connectedProjectIds: [] }, undefined],
  [{ projects: 'all', connectedProjectIds: ['alpha', 'beta'] }, undefined],
] as const)('managerShellProjectId(%o) is %s', (manager, id) => {
  expect(managerShellProjectId(manager)).toBe(id)
})
```

Match the URL the client really builds. Read one existing `client.ts` call before writing the assertion.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- packages/web/src/routes/task-workspace/terminal-scope.test.ts packages/web/src/routes/manager/manager-view-state.test.ts`
Expected: FAIL. The scope calls go to `/api/v1/p/default/…`, and `managerShellProjectId` is not defined.

- [ ] **Step 3: Implement**

`managerShellProjectId` returns `projects[0]` only when `projects` is an array and `connectedProjectIds` includes it, and `undefined` otherwise. A terminal manager's folder is its first project (`engine.ts` uses `manager.projects[0]`). Update the comment above `projectTerminalScope`: the id is now where the calls go, not only identity.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- packages/web/src/routes/task-workspace packages/web/src/routes/project-terminal packages/web/src/routes/manager/manager-view-state.test.ts`
Expected: PASS. The existing project terminal and drawer tests still pass.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/api/client.ts packages/web/src/routes/task-workspace/terminal-scope.ts packages/web/src/routes/task-workspace/terminal-scope.test.ts packages/web/src/routes/manager/manager-view-state.ts packages/web/src/routes/manager/manager-view-state.test.ts
git commit -m "Point a project shell scope at its own project"
```

### Task 3: Split the manager terminal into a hook and a body

**Files:**
- Modify: `packages/web/src/routes/manager/manager-native-terminal.tsx`
- Test: `packages/web/src/routes/manager/manager-native-terminal.test.tsx`

**Interfaces:**
- Produces:
  - `useManagerTerminal(id: string, options: { connect: boolean; poll: boolean }): ManagerTerminal`. It owns the `connect-terminal` query (enabled when `connect` and the cockpit's terminal capability allows it), the `native-terminal` state query (polls every 2 s while `poll`), and the `experiment` and `launch` mutations.
  - `interface ManagerTerminal` exposes `connection`, `state`, `experiment`, `launch`, `fullAccess`, `setFullAccess`, `session` (resolved exactly as today, lines 55-59), `external: boolean` and `ready: boolean`. `ready` is today's auto-open condition: `kind === 'terminal'`, or `kind === 'external'` with a `peer`.
  - `ManagerTerminalBody({ id, terminal, fill }: { id: string; terminal: ManagerTerminal; fill?: boolean })`. It renders everything inside today's `DialogContent` after the header: the peer link, the waiting reason, the attach line, the "join from the project folder" hint, the pane, the label, Reopen, the experimental Claude launch, Full access with Open native session, and errors. With `fill`, the pane container is `relative min-h-0 flex-1` instead of `relative h-96`, and the body is a full-height flex column.
  - `ManagerNativeTerminal({ id, preferChat })` keeps its name, button and pop-up, built from the two pieces above. Its behavior is unchanged: on a phone it connects only after a tap, on a desktop it auto-opens as today. Task 4 stops rendering it on desktop.

- [ ] **Step 1: Write the failing tests**

Keep the four existing tests unchanged; they pin the pop-up's behavior. Add:

```ts
it('renders the launch controls in the body when no terminal runs', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'ordinary', experimentalClaude: true })
  api.getManagerNativeTerminal.mockResolvedValue({ sessions: [], available: true })
  render(<Body fill />) // a harness calling useManagerTerminal('sales', { connect: true, poll: true })
  expect(await screen.findByRole('button', { name: 'Open experimental Claude project terminal' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open native session' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('fills its container with the connected session', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'terminal', created: false, session: { id: 'native-session', label: 'Project manager · Sales', exitCode: null } })
  render(<Body fill />)
  const pane = await screen.findByText('Session native-session')
  expect(pane.closest('[data-slot="manager-terminal-pane"]')?.className).toContain('flex-1')
})
```

Add `data-slot="manager-terminal-pane"` to the pane container.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- packages/web/src/routes/manager/manager-native-terminal.test.tsx`
Expected: the new tests FAIL, because `useManagerTerminal` and `ManagerTerminalBody` are not exported.

- [ ] **Step 3: Implement the split**

Move code; change no behavior. The pop-up's `open` state and `mayAutoOpen` ref stay in `ManagerNativeTerminal`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- packages/web/src/routes/manager/manager-native-terminal.test.tsx`
Expected: PASS, all six tests.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/routes/manager/manager-native-terminal.tsx packages/web/src/routes/manager/manager-native-terminal.test.tsx
git commit -m "Split the manager terminal into a connection hook and a body"
```

### Task 4: Chat and Terminal tabs on the desktop manager page

**Files:**
- Modify: `packages/web/src/routes/manager/manager-chat.tsx` (header near line 750, body near lines 755-930)
- Test: `packages/web/src/routes/manager/manager-terminal-tabs.test.tsx` (new)

**Interfaces:**
- Consumes: `readManagerView`, `writeManagerView`, `chooseManagerTab` and `ManagerTab` (Task 1); `useManagerTerminal` and `ManagerTerminalBody` (Task 3).
- Produces: `tabbed` in `ManagerChat`, true when the Global Constraints' conditions hold. `tab: ManagerTab` and `selectTab(tab)` are used by Task 5's layout.

Behavior:
- When `tabbed`, the header shows a shadcn `Tabs` list (`data-slot="manager-view-tabs"`) with triggers **Chat** and **Terminal**, where today's terminal button sits. `ManagerNativeTerminal` is not rendered. When not `tabbed`, the header renders `ManagerNativeTerminal` exactly as today (phones).
- When `waiting > 0`, the Chat trigger shows the count as a badge, and its accessible name is `Chat, <n> waiting`.
- `useManagerTerminal(manager.id, { connect: tabbed, poll: tabbed && tab === 'terminal' })`.
- Initial tab: until the user clicks, `chooseManagerTab({ stored, preferChat, terminalReady: terminal.ready && !composerFocused })`. Re-evaluate when `terminal.ready` changes, but never move away from Chat once the user has typed or focused the composer during this visit, so the page does not jump mid-draft. `preferChat` is the expression at line 751. Clicking a tab sets it and calls `writeManagerView(id, { ...view, tab })`. A forced Chat (`preferChat`) never writes.
- Chat tab: return cards, Needs you bar, transcript and composer area stay mounted inside one `flex min-h-0 flex-1 flex-col` wrapper, with `hidden` set when the Terminal tab is active. Header, inactive banner, `ReplyAnnouncer`, the Watching panel and the sheet stay outside it.
- Terminal tab: `<ManagerTerminalBody id={manager.id} terminal={terminal} fill />` in a `flex min-h-0 flex-1 flex-col` region (`data-slot="manager-terminal-tab"`), mounted only while the tab is active.

- [ ] **Step 1: Write the failing tests**

Build the harness from `manager-routes.test.tsx`'s `renderAt` (health `capabilities: { managers: true, terminal: true }`, `managerFixture({ id: 'm1', autonomous: true, projects: ['beta'] })` and a second `m2`; the fixture's `connectedProjectIds` is `['alpha', 'beta']`). Mock `./manager-native-terminal` so that `useManagerTerminal` returns a controllable object, `ManagerTerminalBody` renders `<div>Terminal body {id}</div>`, and `ManagerNativeTerminal` renders `<button>Manager terminal</button>`. Mock `@/lib/phone-app`.

```ts
it('opens the terminal tab on a desktop visit once the terminal is ready', async () => {
  terminal.ready = true
  renderAt('/manager/m1')
  expect(await screen.findByText('Terminal body m1')).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Terminal' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('button', { name: 'Manager terminal' })).toBeNull()
})
it('stays on chat when a decision is waiting, and badges the tab', async () => {
  terminal.ready = true
  server.managers = [managerFixture({ id: 'm1', autonomous: true, projects: ['beta'], pendingActions: 1, pendingQuestions: 1 }) // waiting = needsYouCount = 2]
  renderAt('/manager/m1')
  expect(await screen.findByRole('tab', { name: 'Chat, 2 waiting' })).toBeTruthy()
  expect(screen.queryByText('Terminal body m1')).toBeNull()
})
it('remembers the tab the user picked for that manager only', async () => {
  terminal.ready = true
  renderAt('/manager/m1')
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Chat' })) // Radix tabs select on mousedown
  expect(readManagerView('m1').tab).toBe('chat')
  expect(readManagerView('m2').tab).toBeUndefined()
})
it('keeps a draft across a switch to terminal and back', async () => {
  renderAt('/manager/m1')
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'half a thought' } })
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Terminal' }))
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Chat' }))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('half a thought')
})
it("shows the second manager's own tab after navigating between managers", async () => {
  writeManagerView('m1', { tab: 'terminal', dock: { open: false, height: 256 } })
  writeManagerView('m2', { tab: 'chat', dock: { open: false, height: 256 } })
  // render m1, assert 'Terminal body m1'; navigate to /manager/m2; assert Chat selected and no 'Terminal body m1'
})
it.each([['phone', true, true], ['inactive manager', false, false]])('keeps today\'s single view for a %s', async (_, isPhoneValue, autonomous) => {
  // phone: no tablist, the "Manager terminal" button is present. Inactive: no tablist and no button.
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- packages/web/src/routes/manager/manager-terminal-tabs.test.tsx`
Expected: FAIL, because there is no tab list.

- [ ] **Step 3: Implement the tabs in `manager-chat.tsx`**

- [ ] **Step 4: Run the manager suite**

Run: `npm test -- packages/web/src/routes/manager`
Expected: PASS, including `manager-routes.test.tsx`. Its health has no `terminal` capability, so its pages stay untabbed.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/routes/manager/manager-chat.tsx packages/web/src/routes/manager/manager-terminal-tabs.test.tsx
git commit -m "Show the manager terminal as a tab beside chat on desktop"
```

### Task 5: Docked project shell

**Files:**
- Modify: `packages/web/src/routes/manager/manager-chat.tsx`
- Test: `packages/web/src/routes/manager/manager-terminal-tabs.test.tsx`

**Interfaces:**
- Consumes: `managerShellProjectId` and `readManagerView`/`writeManagerView` (Tasks 1 and 2); `projectTerminalScope` (Task 2); `TerminalDrawer` from `../task-workspace/terminal-drawer`, loaded lazily the way `project-terminal.tsx` does.

Behavior:
- `shellProject = tabbed ? managerShellProjectId(manager) : undefined`. With no `shellProject`, there is no toggle and no dock.
- The header has a ghost icon button with `TerminalIcon` (`data-slot="manager-shell-toggle"`, `aria-label="Project shell"`, `aria-pressed={dock.open}`), next to the tabs.
- The bare backtick key toggles the dock, with the same guards as `task-workspace.tsx:500-530`: no modifier or repeat, `!isEditableTarget(event.target)`, and no open `[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]`.
- When open, `<TerminalDrawer scope={projectTerminalScope(shellProject)} height={dock.height} onHeightChange={…} onClose={…} />` renders at the bottom of the chat column, below both tab regions, so it shows under either tab and the Watching panel keeps its full height. No `onMoveToColumn` and no `onOpenInBrowser`. Build the scope with `useMemo` keyed on `shellProject`.
- Open state and height persist through `writeManagerView`. The dock starts closed.

- [ ] **Step 1: Write the failing tests**

Mock `../task-workspace/terminal-drawer` to render `<div data-testid="dock">{scope.key}</div>` with a close button that calls `onClose`.

```ts
it('opens the project shell for the manager\'s own project and remembers it', async () => {
  renderAt('/manager/m1') // manager projects ['beta'], connectedProjectIds ['beta']
  fireEvent.click(await screen.findByRole('button', { name: 'Project shell' }))
  expect((await screen.findByTestId('dock')).textContent).toBe('project:beta')
  expect(readManagerView('m1').dock.open).toBe(true)
})
it('toggles the dock with ` outside text fields, dialogs and menus only', async () => {
  renderAt('/manager/m1')
  fireEvent.keyDown(document.body, { key: '`' })
  expect(await screen.findByTestId('dock')).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('textbox'), { key: '`' })
  expect(screen.getByTestId('dock')).toBeTruthy()
  // with a [role="dialog"] element present, a body keydown changes nothing
})
it('shows the dock under the terminal tab too', async () => { /* open dock, select Terminal, dock still present */ })
it.each([['all projects', 'all'], ['an unregistered project', ['gone']]])('has no shell for %s', async (_, projects) => {
  // no "Project shell" button, and a body ` keydown renders no dock
})
it('starts closed and restores a stored height', async () => {
  writeManagerView('m1', { dock: { open: true, height: 400 } })
  // dock present, mocked drawer receives height 400
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- packages/web/src/routes/manager/manager-terminal-tabs.test.tsx`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement the dock**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- packages/web/src/routes/manager packages/web/src/routes/task-workspace packages/web/src/routes/project-terminal`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/routes/manager/manager-chat.tsx packages/web/src/routes/manager/manager-terminal-tabs.test.tsx
git commit -m "Dock a project shell under the manager tabs"
```

### Task 6: Docs and gates

**Files:**
- Modify: `docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx` (§ "Open the project manager's terminal", lines 68-76, and line 94's "From the cockpit, **Manager terminal** opens the coding agent itself.")

- [ ] **Step 1: Rewrite the section**

Cover the following:
- On desktop, the manager page has **Chat** and **Terminal** tabs. The Terminal tab shows the running project terminal, and the launch controls when none runs.
- The page opens on Terminal once the terminal is connected, unless a decision waits, a draft exists, or a link points into the chat. After that, it opens on the tab you last chose for that manager.
- The Chat tab shows how many items wait on you.
- **Project shell** (or the `` ` `` key) docks a plain shell in the manager's project folder, shared with the project's Terminal page. Your commands there never reach the manager.
- On a phone, **Manager terminal** opens the terminal on tap, as before.

Follow the house style: short sentences and a `> **Good to know**:` note if useful.

- [ ] **Step 2: Run the gates**

Run in order:

```bash
npm run docs:check
npm run typecheck
npm test
npm run build
```

Expected: docs:check prints `Checked … pages`, typecheck passes, and the build exits 0. `npm test` passes except the known environmental `read-only-workflow.test.ts` (it needs a Codex login) and the load-sensitive engine test "hands a watch check each waiting task's open question id". If either fails, rerun its file alone to confirm.

- [ ] **Step 3: Commit**

```bash
git add docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx
git commit -m "Document the manager page's terminal tab and project shell"
```
