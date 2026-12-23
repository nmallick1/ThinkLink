# /thinklink — Browser review loop for AI agents (spec v2)

This specification covers the browser review workflow. See the README for
current command names and installation.

## 1. Goal
Show agent output (a plan, or any answer) in a local browser page. The user annotates, edits and pastes screenshots there. One click sends the decision back to the agent. The tool uses only code and hooks: no AI, no MCP and no npm dependencies.

## 2. Non-goals
- No PR creation and no code-review workflow of its own. The Review diff tab (F20) only helps the user review a branch's diff before a PR; it never creates a PR, commits, pushes or changes files.
- No sharing, no cloud, no telemetry and no update checks.
- No reading of session logs or transcripts. The last message comes from the agent itself, or from the reply text that the app sends to its stop hook.

## 3. Features
| # | Feature | Details |
|---|---|---|
| F1 | Plan intercept | A hook catches the plan-exit step and opens the plan in the browser. The agent waits for a decision. Approve lets the plan run. Feedback denies the step and sends the reason back to the agent. |
| F2 | Folder toggle | `/thinklink off`, `/thinklink on` and `/thinklink status` turn plan intercept on or off for the current folder. The agent's shell cannot read the session id, so state uses a hash of `cwd`. The default is on. |
| F3 | `/thinklink <prompt>` | The agent answers the prompt into `<tmp>/thinklink-<id>.md`, then runs `thinklink open <file>` and waits for feedback. |
| F4 | `/thinklink` with no prompt | In Claude Code and Codex, the `Stop` hook saves the final reply text that the app sends (`last_assistant_message`), and a prompt-submit hook counts turns. `thinklink last --request <UUID>` opens the saved reply only when it is from the turn just before `/thinklink`. Otherwise it prints `UNAVAILABLE`. In that case, and in all other apps, the agent repeats its last message word for word into the file, then follows the F3 flow. Copilot stop hooks send no reply text (verified with the Copilot SDK 1.0.129), so Copilot always uses the agent copy. |
| F5 | Inline comments | Selecting text opens the comment pane and its comment box, and keeps the selected text highlighted during typing. The pane stays open while comments exist; otherwise it takes no space. Saved comments are listed newest first, below the new-comment box; their numbers keep creation order and match the document markers and the feedback order. Saved comments highlight and underline only that text, with a clickable numbered superscript. Anchors include text offsets so repeated words remain distinct; drafts retain them across reload. |
| F6 | Inline edits | Edit text marks commented source as `*text*[1]` in the editor. After an edit, Your changes exposes a collapsible live unified diff and Undo all edits restores the original text. Generated markers never enter the submitted Markdown or diff; user-typed Markdown is kept. Entering edit mode saves a started comment. Preview restores selection highlights and warns when quoted text was changed or removed; comments are kept. Diff errors appear outside the collapsed panel. The agent gets the edits as a unified diff. |
| F7 | Overall comment | One compact free-text box below the document, visible without opening the comment pane. |
| F8 | Screenshots | After selecting text and opening its comment, the user can paste or drop a screenshot into that comment. A general screenshot can be pasted into the overall comment. The image is saved in `<review-dir>/img/`; the agent gets its file path, not base64. The maximum size is 5 MB per image. |
| F9 | Two buttons | **Done** is active unless an image is still uploading. **Request changes** appears after a comment, edit or image is added and is disabled during screenshot uploads. There is no repeated Done hint; its tooltip explains the decision. The review opens directly in a browser tab and shows confirmation after submission. |
| F10 | Decision rules | If the user clicks Done with no comments, the result is approved. If every comment matches an approval phrase (lgtm, looks good, all good, approved, ship it, 👍, and a list the user can configure), the result is also approved. All other cases send feedback. Request changes always sends feedback. |
| F11 | Feedback format | Markdown in this order: the decision; then each comment as `§ Heading > Sub — "quoted text" → comment`; then the diff; then the image paths; then the overall comment. |
| F12 | Plan revisions | When the agent submits a revised plan, the page shows what changed since the previous version (a line diff of the stored copy). |
| F13 | Session sidebar | The left pane lists title and real session ID as a smaller, muted suffix, with search and status. Selecting a session loads its latest review in place. Drafts remain separate, including unfinished comments and screenshots. Entries with no session ID are not grouped or guessed. Drag its right edge, or focus it and use the arrow keys, to resize it; the comment pane resizes the same way from its left edge. Widths are saved in the browser; double-click a handle to reset it. Handles are hidden in single-column layouts. A small × on each entry removes it from the list; its files stay until normal cleanup. Removing a review that is still waiting asks first and defers it, so the agent stops waiting. A new review in that session, or `thinklink reopen`, shows it again, and `/thinklink explain` still reopens a removed exploration. |
| F14 | Referenced files | Local `.md` paths become collapsed inline buttons; the file is read on expansion. Local PNG, JPEG, GIF and WebP references display immediately. Support Markdown links, inline code, quoted paths and bare paths without spaces; ignore fenced code examples, remote URLs, network paths and other types. Resolve relative paths beside the source document, then the command and session working folders, then the current Copilot session folder and its `files` subfolder. Carry session working-folder context through the hook and derive session files from its real ID, without reading logs or transcripts. Normal `/thinklink` needs no `--base-dir`; it opens from the reviewed project's working folder. The optional CLI override replaces the default roots. Nested references resolve beside their file. Do not search other projects or sessions, or guess partial filenames. Files are read-only, with source-file context on comments and screenshots. Embeds stay out of parent text and diffs. The authenticated API accepts only registered reference IDs. Limits: 1 MB Markdown, 5 MB images, eight nested levels. Show read/display errors with Retry. |
| F15 | Previous feedback | On a revision after feedback, show a collapsed section containing the previous comments, edits, overall note and screenshots. Plan hooks retain the previous feedback ID; on-demand revisions pass `--previous <id>`. Validate the session, harness, review type and feedback status. For older plan revisions, use a unique exact `prev.md` match within the same session and harness; do not guess if multiple reviews match. Screenshot reads require authentication and a filename present in the predecessor's feedback. Show missing screenshots with Retry. History expires with the review retention setting. |
| F16 | Deferred review | Closing the last tab of a pending review defers the wait after a grace period; it does not approve, reject or close the review. Reloads and other open tabs prevent deferral. Switching sessions does not defer. Reopen by review ID and resume after a decision. A stopped idle dashboard preserves pending reviews. A lost connection can also defer; reconnecting resumes without a decision. |
| F17 | Emoji in comments | A compact, closed-by-default picker inserts common emoji at the cursor or replaces selected text in new comments, saved comments and the overall comment. System emoji input remains available. Emoji survive drafts and feedback, and existing approval rules remain unchanged. |
| F18 | Document anchors | Markdown fragment links navigate to generated heading anchors or safe explicit anchors in the same document. Embedded Markdown uses its own anchor scope. Links retain dashboard access and review context across reloads, browser history and new tabs; missing targets report an error. |
| F19 | Markdown comments | New, saved and overall comment boxes highlight Markdown syntax in place as the user types, like a code editor: markers stay visible but dimmed, and headings, bold, italic, code, links, strike-through and quotes are styled. A highlighted copy of the text sits behind a transparent textarea, so typing, the caret, emoji insertion and screenshot paste are unchanged. Styles never change glyph widths, so the text and caret stay aligned. There is no separate preview. The agent receives the Markdown source. |
| F20 | Review diff tab | A **Review diff** tab beside Document shows the review folder's Git changes against the base branch: `origin/main`, then `origin/master`, `origin/HEAD`, `main` or `master`, as last fetched. **Include uncommitted changes** is on by default: it compares the merge base with the working tree and adds untracked files. Clearing it shows commits only, from the merge base to `HEAD`, as a PR would. Files are grouped, in this order of precedence: **Generated or build output** (build folders, lock files, hashed, minified or compiled files, `linguist-generated`), **Temporary or script files** (logs and backups; new scratch, probe or `tmp` files), **This feature** (paths the agent's edit tools named, plus files that changed after the session's first hook call, from a `git status` snapshot taken then), and **Other changes**. Each file shows its status, line counts and reason, and loads its diff on demand. Each change shows 3 unchanged lines around it. Arrow buttons in the rows above, between and below the changes show 10 more hidden lines up or down, or all of a gap of 10 lines or fewer; the lines come from the current version of the file, at most 1,000 per request. A pop-out button on each modified file opens the whole-file diff in a read-only dialog; the dialog content is discarded when it closes, so the main view stays small. Diffs with more than 1,000 changed lines, or new files over 256 KB, load only after **Load diff**; a view of more than 5,000 lines renders only after the user confirms. Opening a diff comment's line loads its file. The diff shows **Inline** or **Side by side**; the choice and the uncommitted setting persist. **Fetch** runs `git fetch` for the base branch only when clicked and refreshes the view. A **+** button on a diff line starts a comment; diff comments join the normal comments, screenshots and decision, and the feedback names the file, line, side and comparison. Image files (PNG, JPEG, GIF, WebP, BMP, ICO, AVIF and SVG) show the base and new versions as rendered images instead of a text diff, side by side or stacked to match the layout, with their dimensions and size. SVG is shown through a data: URL, so its scripts never run. **Comment on this file** adds a comment about the whole image; the feedback names the file and "whole file". Limits: 20,000 files, 2 MB per diff, 1 MB per untracked text file and 10 MB per image; other binary files and symbolic links are not shown. Git runs without a shell, with fixed arguments, `core.fsmonitor` off and terminal prompts off; only paths in the current list can be diffed. Files created by shell commands are linked to the session only through the snapshot, and a session with no hook data has no feature group. |

## 4. Architecture
```
thinklink (Node >= 18, no npm deps)
├─ thinklink open <file> [--plan] [--session <id>] [--previous <id>] -> starts the review, prints review id, returns at once
├─ thinklink last --request <uuid>                  -> opens the stop-hook reply from the previous turn, or prints UNAVAILABLE
├─ thinklink wait <review-id> [--timeout s]         -> blocks, prints feedback on stdout; can be resumed
├─ thinklink reopen <review-id>                     -> reopens an existing review and dashboard
├─ thinklink hook <harness>                         -> hook entry: reads hook JSON on stdin, writes the harness JSON reply
├─ thinklink on|off|status [--cwd <path>]
└─ thinklink install|uninstall [--harness all|copilot|claude|codex|vscode|...]
```
- **Server:** Node `http` bound to `127.0.0.1`, on a random port. Each review gets a random 128-bit token in its URL. The server checks the Host and Origin headers to block DNS rebinding. Only one server runs per review.
- **Browser page:** Static files (`ui/index.html`, `app.js`, `style.css`, `shared.js`) with vanilla JS. `ui/shared.js` holds the Markdown renderer and the approval rules, and Node uses the same file. A small built-in Markdown renderer covers headings, lists, code, tables and links, and escapes all HTML. The page has no CDN or external assets, and its Content-Security-Policy is `default-src 'self'`.
- **Browser launch:** `rundll32 url.dll,FileProtocolHandler` on Windows, `open` on macOS and `xdg-open` on Linux. In VS Code, set `THINKLINK_BROWSER=vscode` to print the URL instead, so the user can open it in the Simple Browser.

## 5. Support for each app
"Plan intercept" means F1. "On-demand" means F3 and F4. Items marked **verify** are not yet tested.

| App | Plan intercept mechanism | On-demand mechanism | Install location | Status |
|---|---|---|---|---|
| GitHub Copilot CLI | `preToolUse` hook, matcher `exit_plan_mode`, reply `permissionDecision` allow or deny with a reason | Skill or plugin command `/thinklink` | `~/.copilot` plugin (hooks + skill) | Supported |
| Claude Code (CLI, desktop, IDE extension) | `PreToolUse` hook, matcher `ExitPlanMode` | `~/.claude/commands/thinklink.md`; `UserPromptSubmit` and `Stop` hooks save the last reply for F4 | `~/.claude/settings.json` | Supported |
| VS Code (Copilot agent) | Reads the same Copilot hook files in `~/.copilot/hooks/`, so the Copilot install covers it. VS Code also has a built-in Plan Review card. | Prompt file `thinklink.prompt.md` | `%APPDATA%/Code/User/prompts` + `~/.copilot/hooks` | **Verify** the plan tool name and plan file location. |
| GitHub Copilot desktop app | Same Copilot hook format and `~/.copilot/hooks/` | `~/.copilot/skills/thinklink` | `~/.copilot` | **Verify** the plan flow. |
| OpenAI Codex (CLI and app) | Has no plan-exit tool. A `Stop` hook with `permission_mode == "plan"` returns `decision: block` with the feedback as the reason. | `~/.codex/prompts/thinklink.md`; `PreToolUse` attaches the session, and `UserPromptSubmit` and `Stop` save the last reply for F4 | `~/.codex/hooks.json` | **Verify** on Windows (Plannotator says Codex hooks are off on Windows). |
| Gemini CLI | `BeforeTool` hook, matcher `exit_plan_mode` | Custom TOML command | `~/.gemini/settings.json` | **Verify** |
| Windsurf (Cascade) | Not possible. Only pre-action hooks can block, and plan output is a post-response event. | Workflow `/thinklink` | `~/.codeium/windsurf` | On-demand only |
| Cursor | None (not built) | `~/.cursor/commands/thinklink.md` | `~/.cursor/commands` | On-demand only. Installed only with `--allow-cursor`. |
| Cline / Roo Code | None | Workflow or slash command | Their user rules folders | On-demand only |
| Claude.ai chat / Claude desktop chat (not Claude Code) | None. It cannot run shell commands. | None | — | Out of scope |

## 6. Hook timeouts and blocking (main risk)
**Facts** (from the GitHub Copilot hooks reference):
- The default `timeoutSec` is 30 seconds.
- When a `preToolUse` hook times out, the call goes through the **normal permission flow**. In interactive mode, the user then sees the built-in plan approval prompt, so the plan does not run on its own. In autopilot or allow-all mode, the plan proceeds.
- A deny returns `permissionDecisionReason` to the agent as the tool result. It is not a user message.
- Scoped subagent Stop hooks are ignored after 8 blocks in a row. This limit is documented only for those hooks.

**Re-entry design: "Wait, I need more time"**
Before its timeout, the hook sends the agent a wait message for the user. The agent then calls the tool again, so the hook runs again. How the message is sent depends on the hook type:
- **`preToolUse` / `PreToolUse` hooks** (Copilot CLI, Claude Code, VS Code, Gemini): the hook returns `deny`, and the wait message is the `permissionDecisionReason`. The agent gets the message as the tool result, not as a user turn.
- **Stop hooks** (Copilot `agentStop`, Codex `Stop`, VS Code `Stop`, Cursor `stop`): the hook returns `decision: "block"`, and the wait message is the `reason`. The Copilot reference says that this "forces another agent turn using reason as the prompt", so here the message works as a new prompt.

The wait message:
`Wait, I need more time. I am still reviewing your plan in the browser (review <id>). Do not change the plan. Call exit_plan_mode again now with the same plan.`
1. The first call to `exit_plan_mode` (or `ExitPlanMode`) runs the hook. The hook hashes the plan, then starts a **detached** review server keyed by session id and plan hash, and opens the browser.
2. The hook waits for a decision for up to `timeoutSec − 10 s`. It uses a long-poll to the server, not a sleep loop.
3. If you decide in time, the hook returns allow, or deny with your feedback.
4. If time runs out first, the hook sends the wait message above: `deny` for a `preToolUse` hook, or `block` for a Stop hook.
5. The agent calls the tool again, and the hook runs again with the same hash. The hook attaches to the same server, so the browser state and your comments stay. It does not open a new tab.
6. If the hash changes, the agent changed the plan. The page then shows a "plan changed" banner with a diff.
7. Each retry costs one model turn. Use a long `timeoutSec`, such as 1500 s, so retries are rare (about 2 per hour).
8. After `maxRetries` (default 6), the hook stops and asks the agent to end its turn with: "Waiting for plan review. Say 'continue' when done." On the next call, the hook takes the decision from the server.

**Risks**
- The agent may not follow the retry instruction. It could edit the plan, call other tools or stop. Mitigation: step 6 above. Also, the `/thinklink` skill text tells the agent the exact retry rule.
- Some apps show a deny as an error in their UI. This is a cosmetic issue.
- Codex, VS Code and Cursor Stop hooks (`decision: block` with reason) also cause another agent turn, and each turn uses credits. Check `stop_hook_active`, and apply the same `maxRetries` limit.

**Other rules**
- The Claude Code Bash tool times out after 2 minutes by default (10 minutes at most). For on-demand reviews, the skill runs `thinklink wait <id>` again in a loop until it gets a result.
- Every hook checks the off switch first and exits at once if it is off, so no server starts. The switch is per folder (by `cwd`), not per session, because the agent's shell cannot learn the session id. `THINKLINK_OFF=1` turns it off everywhere.
- The dashboard stays available after submission. Switching sessions preserves pending reviews. Closing the last tab defers the wait without a decision; reopen the review later to continue. After two hours without a heartbeat the server defers its pending reviews and exits.
- Each review's draft (comments, the open comment box, the overall comment, edited text, screenshots, and edit mode with its cursor) is saved in the browser's local storage and restored after a refresh. Only a tab with unsaved changes writes the draft; other tabs on the same review load it as it changes, so an idle tab never overwrites newer edits. Local storage is per port, so drafts follow the dashboard port, which a restarted dashboard reuses when it can.

## 7. Resource limits
- Reviews reuse a live dashboard server when available, but only when its protocol and build match. The build is a hash of the installed server code and dashboard page files, so after an update a new review starts a new dashboard rather than serving old pages or code. It exits after two hours without a heartbeat.
- The browser sends a heartbeat every 15 s and refreshes the session list every 5 s. `wait` uses HTTP long-poll; pending waits check saved results every 500 ms so feedback submitted through any dashboard reaches the correct caller.
- The request body is limited to 10 MB. Images are written to disk at once and not held in memory.
- Target memory use is under 40 MB per review, and idle CPU use is close to 0. Measured on Windows: 20.8 MB private, 59 MB working set (includes shared DLLs), 0 CPU over 20 s idle.
- Review folders older than 7 days are deleted on the next run.

## 8. Security
- The server binds only to 127.0.0.1, with a token in each URL and Host and Origin checks.
- All Markdown is escaped, and no raw HTML is rendered.
- The only network traffic is to localhost, except `git fetch` when the user clicks **Fetch** in the Review diff tab. The tool sends no telemetry.
- Images and reviews are stored under `~/.thinklink/reviews/<id>`, with user-only permissions. Session change tracking (touched paths and the first `git status` snapshot) is stored under `~/.thinklink/changes/` and expires with the review retention setting.

## 9. Tests
- Unit tests: the decision rules (F10), the feedback format (F11) and the Markdown escaping.
- Hook contract tests: feed each harness's sample stdin JSON, then check the stdout JSON and exit code.
- Server tests: token check, Origin rejection, body limit, session grouping, selected-review feedback isolation, shared-server reuse, and hook session capture.
- Manual end-to-end test in Copilot CLI and Claude Code: plan approve, plan feedback, `/thinklink` with a prompt, `/thinklink` with no prompt, and screenshot paste.

## 10. Decisions
1. VS Code and the Copilot app: covered by the Copilot hook in `~/.copilot/hooks/`. This is in addition to the built-in Plan Review card. The user can turn it off with `/thinklink off`.
2. Cursor: on-demand only, and only with `--allow-cursor`.
3. Status: session sidebar and hook-to-command session identity bridge implemented. Review links grant local dashboard access across sessions; no login is needed.

## 11. Open questions
1. Real end-to-end test in Copilot CLI, VS Code and the Copilot app after install.
2. Does `allow` on `exit_plan_mode` skip the Copilot built-in approval prompt?
3. Codex Stop hook fields and Windows support; Gemini hook format.
# Explain diagrams

`/thinklink explain <question>` uses a bundled Excalidraw editor. A review keeps
the initial agent scenes, edited scenes, and a durable path- and element-targeted
request queue. The overview and one detail level are prepared initially; the
agent supplies deeper scenes on demand. A modal with breadcrumbs presents each
detail. Evidence is associated with box IDs. Done ends exploration and does not
approve implementation. User scene edits use revision checks; agent replies do
not replace edited scenes. Cross-level connectors are deferred.

The Feedback sidebar is resizable. Its question box highlights Markdown syntax in
place, like F19, and sent questions and agent answers render as Markdown with the
review page's renderer (`/shared.js`). Sidebar text is selectable, and Ctrl+C copies selected
sidebar text instead of canvas elements.
