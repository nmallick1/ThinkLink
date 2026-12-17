# ThinkLink — understand and review AI agent output

Open a plan, or any agent answer, directly in a local Markdown review page. Select text to comment on it; paste a screenshot into that comment or into the overall comment. Edit text, then click **Done** or **Request changes**. Close the tab when ready.

The selected text stays highlighted while you write. Saved comments underline and highlight only their selected text, with a numbered superscript. Click a number to focus its comment.

Markdown links to headings and explicit anchors navigate within the review. Links in expanded Markdown files stay within that file. Reloading or opening an anchor link in another tab retains the review context.

Use the smile button in a comment or the overall comment to insert a common emoji at the cursor. Your system emoji keyboard also works.

**Edit text** marks commented text inside the source as `*text*[1]`. After an edit, **Your changes** opens a live diff and **Undo all edits** restores the original text. Generated markers are display-only: they do not change the submitted Markdown or its diff. Markdown you type yourself is kept. Entering edit mode saves any comment you have started. **Preview** restores selection highlights; if the quoted text was changed or removed, a warning appears and the comment is kept.

The comment pane appears when you select text or have comments. Otherwise, the document uses the available width. A compact overall-comment field stays below the document. **Request changes** appears only after feedback, an edit or a screenshot is added. Screenshot upload status and errors remain visible when needed; routine instructions stay in tooltips.

## ThinkLink, explained by ThinkLink

If you can understand what this repo does by looking at this diagram, ThinkLink is for you.

We asked:

> `/thinklink explain Help me understand this entire repo, logical flowchart, decisions made, different components in use etc`

**Overview**

[![ThinkLink repository overview diagram](docs/images/thinklink-repo-overview.png)](docs/images/thinklink-repo-overview.png)

And drilled down into the hook adapter:

[![Plan interception and re-entry diagram](docs/images/thinklink-hook-drill-down.png)](docs/images/thinklink-hook-drill-down.png)

## Referenced files

Local `.md` paths become inline expand buttons. They start collapsed; the file is read only when opened. Local PNG, JPEG, GIF and WebP files display immediately. Paths can be Markdown links, inline code, quoted paths, or bare paths without spaces. Use backticks, quotes or `<...>` link targets for paths with spaces. Paths inside fenced code blocks remain examples, not embeds. Remote URLs, network paths and other file types are not loaded.

Relative paths resolve beside the source document, then against the command's working folder, the session's working folder, and the current Copilot session folder and its `files` subfolder. The session hook carries the working folder; the real session ID identifies its files. No session logs or transcripts are read. References inside an expanded Markdown file resolve beside that file. Referenced files are read-only; the main editor still edits only the review text. Comments and screenshots on embedded Markdown include its source file in the feedback. Clicking a saved comment reopens its file.

Normal `/thinklink` use needs no `--base-dir`. The agent opens the review from the project it is reviewing; session files resolve automatically. Files outside these known folders need absolute paths in new content. The tool never searches other projects or other sessions, and never guesses partial filenames. `--base-dir` remains an optional override for direct CLI use; when supplied, it replaces the default roots for relative references.

File access requires the dashboard token and an ID registered from the review or an opened Markdown file, not a browser-supplied path. Previews are limited to 1 MB per Markdown file, 5 MB per image and eight nested levels. Read or image-display errors appear at the reference with Retry. Generated embeds never enter the review text or its diff.

- Only code and hooks. No AI, no MCP, and no runtime npm installation. Needs Node 18+. The optional explain editor is a bundled build of the Excalidraw fork.
- Localhost only (`127.0.0.1`), with a random token per review. No telemetry. No network calls.
- Reviews reuse a live local dashboard server when available. It stays available after a decision and exits after two hours without a heartbeat.

## Session sidebar

The left pane lists sessions as **title - session ID**, newest first, with a smaller, muted ID suffix. Click a session to see its latest review without leaving the page. Search by title, ID or harness. Pending drafts stay separate, including unfinished comments and screenshots. Completed reviews remain readable.

Reviews need a real session ID. Copilot, Claude and Gemini pre-tool hooks attach it and the working folder when the command uses `path --request <unique-UUID>`. Other harnesses must supply `open <file> --session <actual-ID> --harness <name>`. The command fails if the ID is unavailable; it never groups unrelated sessions by folder. Older reviews with no session ID do not appear in the sidebar. Entries expire with the configured review retention (seven days by default).

Review links now give local dashboard access across sessions. Keep links private. Host, Origin and token checks still apply; there is no login or cloud service.

When a plan or `/thinklink` response is revised after feedback, **Previous review feedback** appears collapsed above the document. Open it to see the prior comments, edits, overall note and screenshots. This is separate from the plan-version diff and the current review draft. Feedback remains available only while its review is retained (seven days by default). For direct CLI revisions, use `--previous <review-id>` with the same session and harness; unrelated reviews are not linked.

## Install

```powershell
node bin\thinklink.js install                     # Copilot, plus each app whose folder exists
node bin\thinklink.js install --harness copilot,claude
node bin\thinklink.js uninstall
```

Run these commands from a source checkout. The npm package is not published yet.

Reviews and settings use `~/.thinklink`. `THINKLINK_HOME` overrides this location; the legacy `ANNOTATE_HOME` override remains supported when `THINKLINK_HOME` is not set. An earlier `/annotate` command is left in place for compatibility. The Copilot hook keeps its existing `annotate.json` filename so an upgrade does not create duplicate plan reviews.

The new default does not automatically move older `~/.annotate` data. To keep using it without moving files, set `ANNOTATE_HOME` to that folder. Existing review metadata can contain absolute file paths, so renaming the folder alone can break those references.

| App | Plan-mode intercept | `/thinklink` command | Files written |
|---|---|---|---|
| Copilot CLI, VS Code Copilot agent, Copilot app | preToolUse hook on `exit_plan_mode` | skill `/thinklink` (CLI); prompt file `/thinklink` (VS Code) | `~/.copilot/hooks/annotate.json`, `~/.copilot/skills/thinklink/SKILL.md`, `%APPDATA%/Code/User/prompts/thinklink.prompt.md` |
| Claude Code | PreToolUse hook on `ExitPlanMode` | `/thinklink` | `~/.claude/settings.json` (merged, backup kept), `~/.claude/commands/thinklink.md` |
| Codex | Stop hook (`<proposed_plan>`) | `/thinklink` prompt | `~/.codex/hooks.json`, `~/.codex/prompts/thinklink.md` (may need `[features] codex_hooks = true`) |
| Gemini CLI | BeforeTool hook on `exit_plan_mode` | `/thinklink` | `~/.gemini/settings.json`, `~/.gemini/commands/thinklink.toml` |
| Windsurf, Cline, Roo | none | workflow / command | see `lib/install.js` |
| Cursor | none | command | only with `--allow-cursor` |

## Use

- **Plan mode**: when the agent exits plan mode, the review page opens. Done with no comments, or with "LGTM", "looks good", "ship it", and similar, approves the plan. Anything else returns your feedback, and the agent revises the plan. The next review shows a diff against the previous plan.
- **`/thinklink <request>`**: the agent answers in Markdown and opens the answer for review. Example: `/thinklink show me what is done and what remains`.
- **`/thinklink explain <question>`**: the agent chooses a diagram type and layout suited to the explanation and opens an editable, evidence-backed diagram. It prepares detail scenes when they add useful context. Right-click a box for **Drill down**, or use its **+** if the detail exists. Details open in a modal with breadcrumbs. Use a box's evidence badge to view citations, or select it to send a targeted question to the agent. Agent replies appear beside the diagram. **Done pauses the current exploration wait; it does not approve implementation.**

  Use Ctrl+F to search text across all existing levels. Parent boxes highlight matches in their details. Select a result, or use the previous and next buttons, to open it. Levels not yet created are not searched.
- **`/thinklink explain`**: reopen and resume the latest exploration from the current agent session, including after **Done**. Drawings, comments and replies are retained. You can keep editing and autosaving after Done. A new question or drill-down resumes requests; run `/thinklink explain` in the agent session to resume replies.
- **`/thinklink`** (no arguments): the agent repeats its last reply word for word and opens it. It reads no logs or session files.
- **`/thinklink off` / `on` / `status`**: turn the plan-mode intercept off or on for this folder. `ANNOTATE_OFF=1` turns it off everywhere.

### Long reviews

Hooks have time limits. Before the limit, the hook tells the agent "wait, I need more time", and the agent calls again. The new call attaches to the same open review. After 6 retries the agent ends its turn; your review stays open, and a later call picks up the result.

Closing the last tab for a pending review defers it after a short grace period. No decision is recorded, and the agent stops waiting. A quick reload or another open tab prevents deferral. To return later, run `node bin\thinklink.js reopen <review-id>`; after you decide, the agent can run `wait <review-id>` for the result. Switching sessions keeps the review pending without deferring it.

The dashboard stops after its idle limit but keeps pending reviews; `reopen` starts it again. A lost connection can also defer the review; reconnecting resumes it without a decision. Drafts are stored in the browser for that dashboard port. Reviews expire after the configured retention period.

## Settings

`~/.thinklink/config.json` (all optional): `maxRetries`, `hookBudgetSec`, `heartbeatLossSec`, `closeGraceSec`, `idleExitSec`, `keepDays`, `approvalPhrases`.

Environment: `THINKLINK_HOME` (data folder; `ANNOTATE_HOME` is a legacy fallback), `ANNOTATE_BROWSER` (`none`, `print`, `vscode`, or a browser command), `ANNOTATE_OFF=1`.

Reviews older than 7 days are deleted from `~/.thinklink/reviews`.

### Explain editor

The local dashboard serves the editor and its assets. A separate Content Security Policy permits the inline styles and data images needed by Excalidraw, but permits connections only to the local dashboard. The Markdown page keeps its stricter policy. Keep the token-bearing URL private.

The server stores diagram scenes, the agent's original scenes, questions and replies with the review. Scene saves use revisions: a stale tab cannot overwrite another tab's saved scene. If a box's parent scene changes while the agent is preparing its detail, the reply is rejected and the detail must be requested again. Autosave is delayed briefly; the browser warns before navigation while edits are unsaved. Draft questions use browser storage.

An `A` or `U` on a box marks agent-generated detail or user edits in its nested scenes. A box can show both. New drawings use orange by default; you can choose another color. Initial proposed content uses dashed blue; existing content uses solid black. Moving shapes without changing their connections does not count as a user edit.

Question replies are normally text. Ask for a redraw or diagram change in Feedback to receive a replacement scene. It reloads automatically if the scene is unchanged since the request. Otherwise **Reload diagram** asks before replacing newer edits. Removing nested diagrams also requires confirmation; details under retained box IDs, comments and replies are kept. Cross-level arrows, merging agent revisions into user edits, and clickable source-file citations are not implemented. Evidence references appear as text. Closing the page defers the exploration; reopen it and resume waiting as with a Markdown review.

The editor bundle is about 20 MB. To rebuild it from the local fork, install the fork's documented build dependencies, then run `pnpm exec vite build --config explain-app\vite.config.ts` in `excalidraw-fork`. The build retains older assets for open reviews. The generated assets and third-party notices are in `ui\explain`. The fork's local changes must be retained for future rebuilds.

## License and credits

ThinkLink is MIT licensed; see [LICENSE](LICENSE). The Explain editor includes a
modified [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT), based on
commit `0d0121807d4ba7ec50b87f70f2cfcb9dc8817a91`; its source and license are
in `excalidraw-fork`. The editor also bundles third-party packages and fonts
under their own licenses. Their copyright and license notices are in
[`ui/explain/THIRD-PARTY-NOTICES.txt`](ui/explain/THIRD-PARTY-NOTICES.txt).

## Not yet verified

- Plan file location and tool name in VS Code and the Copilot app plan flow.
- Whether `allow` on `exit_plan_mode` skips Copilot's built-in approval prompt.
- Codex Stop hook input fields and Windows support; Gemini hook format.

## Test

```powershell
npm test
```
