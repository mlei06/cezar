# Manager page: Chat and Terminal tabs, with a docked project shell

Short design, 2026-12-06. Web cockpit only; no server or contract change.

## Why

A terminal manager runs in a real Claude, Codex or OpenCode terminal, but the cockpit shows that terminal in a pop-up (`packages/web/src/routes/manager/manager-native-terminal.tsx`): a 768 by 384 pixel box that hides the chat, the question cards and the Watching panel while it is open. The owner wants it to work like an IDE: the terminal takes the main panel, and a separate shell is docked below for the commands the manager asks them to run (`gh auth login`, `ssh`, a sign-in).

## Goals

- **Chat | Terminal** tabs in the manager header. The selected tab fills the main column, full height, and the Watching panel stays on the right.
- A docked bottom panel holding a **plain shell in the manager's project folder**, open under either tab, resizable and collapsible.
- No pop-up for the manager terminal on desktop.

## Non-goals and anti-goals

- No side-by-side split of chat and the manager terminal. Both show the same conversation, so a split shows everything twice in two cramped halves.
- The docked shell is never the manager's own session. Typing there must never enter the manager's conversation.
- No change on phones and in the Cezar shell: no tabs and no dock. They keep today's **Manager terminal** button, which opens the pop-up only when tapped.
- No change to how messages reach the terminal, or to the chat-runner managers that have no terminal.

## Approaches considered

- **A. Tabs that take over the main panel (chosen).** Full room for the terminal, nothing lost because chat mirrors the same conversation.
- **B. A docked split of chat and manager terminal (rejected).** Both visible, but duplicated and cramped.
- The owner chose A, plus a docked plain shell from B's layout for running commands themselves.

## Design

**Tabs.**
- They appear only where the terminal button appears today: the manager is autonomous and active, the cockpit has the terminal capability, it is not single-project, and the screen is not a phone.
- The Terminal tab renders the existing terminal pane at full size. It holds every state the dialog holds now: the waiting reason, the "Open terminal in its cockpit" link for a peer cockpit, the `cezar manager attach` line, the "join from the project folder" hint, the Reopen button, the experimental Claude launch, and Full access with Open native session. While no session runs, those controls fill the tab.
- Leaving the Terminal tab unmounts the pane and leaves the session running, as closing the dialog does now. Coming back reattaches.

**Which tab opens.**
- The auto-open rule becomes the default tab. Terminal opens when a terminal is connected and nothing prefers chat (`preferChat`: something waiting, a draft, a composer focus, a hash or query, a link into settings). Otherwise Chat opens.
- *My call:* once you pick a tab for a manager, that choice wins on later visits (local storage, per manager). `preferChat` still forces Chat, because a waiting card or draft needs the chat.
- *My call:* a question card or approval arriving while you are on Terminal shows a count on the Chat tab. It does not switch tabs for you. The terminal shows its own native dialog for the same question.

**Docked shell.**
- Reuse `TerminalDrawer` with `projectTerminalScope(<manager's first project>)`, the same drawer and shells as the project's Terminal page (#1526). A shell opened in either place appears in both. Tabs inside the dock, the Run menu and the close warning come with it.
- A header button toggles the dock. *My call:* the shortcut matches the task workspace's drawer shortcut if one exists, otherwise none in this change.
- *My call:* the dock's open state and height are remembered per manager in local storage, and it starts closed.
- The dock is hidden when the cockpit's terminal capability is off.

**Removed on desktop.** The manager terminal pop-up and its header icon button. Phones keep both.

## Left to the builder

Component split (a tab container in `manager-chat.tsx`, the dialog body moved into a `ManagerTerminalTab`), styling consistent with the existing `Tabs` component, focus handling when switching tabs, and unit tests for the default-tab rule, the remembered choice, `preferChat`, the phone case, the dock scope and the removed dialog. The managers feature page (`docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx`, "Open the project manager's terminal") is rewritten to describe the tabs and the dock.
