# ThinkLink — understand and review AI agent output

Open a plan or agent response with `/thinklink` → select text in the browser to comment → click **Done** or **Request changes**.

## Install

Requires Node.js 18 or later.

**From npm:**

```powershell
npm install -g thinklink
thinklink install
```

**From this repository:**

```powershell
git clone https://github.com/nmallick1/ThinkLink.git
cd ThinkLink
node bin\thinklink.js install
```

## Use

- **Plan mode:** The browser opens when the agent exits plan mode. Click **Done** to approve, or send feedback for the agent to revise the plan.
- **Review an answer:** Run `/thinklink <request>` to get an answer in the browser. Run `/thinklink` to review the agent's last reply.
- **Explore a diagram:** Run `/thinklink explain <question>`. Edit the diagram, drill down into a box, or ask the agent a question. **Done pauses the exploration; it does not approve implementation.**
- **Resume a diagram:** Run `/thinklink explain` in the same agent session. Your drawings, comments and replies are retained.
- **Referenced files:** Open local Markdown files inline and view local images in the review. Unavailable paths remain plain text.
- **Sessions:** Use the sidebar to switch between reviews and find earlier sessions. Drafts stay separate.
- **Turn plan reviews on or off:** Use `/thinklink on`, `/thinklink off`, or `/thinklink status`.

## ThinkLink, explained by ThinkLink

If you can understand what this repo does by looking at this diagram, **ThinkLink** is for you.

I asked:

> `/thinklink explain Help me understand this entire repo, logical flowchart, decisions made, different components in use etc`

**Overview**

![ThinkLink repository map showing the plan hook, CLI, local dashboard, Markdown review, and Explain editor](docs/images/thinklink-repo-overview.png)

**Drill-down: Automatic plan hook**

![Automatic plan hook flowchart showing when ThinkLink reuses a review, creates a new one, or returns control to the agent](docs/images/thinklink-hook-drill-down.png)

## Review in the browser

I used ThinkLink to refine an earlier agent-generated README. Quick feedback in context also helped me fix a few bugs along the way.

> `/thinklink Open ReadMe.md, I want to make some changes to it`

![ThinkLink Markdown review with comments](docs/images/thinklink-markdown-review.png)

## Privacy

**Your reviews and diagrams stay local.** ThinkLink has no telemetry. Both browser pages, including the bundled Excalidraw editor, can connect only to the local dashboard.

Your AI agent and any external links you choose to open have their own network behavior. Review links grant local dashboard access, so keep them private.

## Works with

| Coding agent | Plan review | `/thinklink` |
|---|---|---|
| Copilot CLI, VS Code Copilot agent, Copilot app | Hook | Skill or prompt |
| Claude Code | Hook | Command |
| Codex | Hook | Prompt |
| Gemini CLI | Hook | Command |
| Windsurf, Cline, Roo | — | Workflow or command |
| Cursor | — | Command; opt in with `--allow-cursor` |

`thinklink install` installs for Copilot and detected apps. Choose specific apps with `thinklink install --harness copilot,claude`.

## Settings

| Setting | Purpose |
|---|---|
| `THINKLINK_HOME` | Data folder; defaults to `~/.thinklink`. |
| `THINKLINK_BROWSER` | Browser command, or `none`, `print`, or `vscode`. |
| `THINKLINK_OFF=1` | Turn off plan reviews everywhere. |
| `~/.thinklink/config.json` | Configure retention, timeouts, retries and approval phrases. |
| `--base-dir` | Optional base folder for file references when using `thinklink open` directly. |

Reviews expire after seven days by default.

## Explain editor

Diagrams are saved locally and can be reopened in the same agent session. Changes save automatically; stale tabs cannot overwrite newer saves. Agent redraws require confirmation when they would replace newer edits or remove nested diagrams.

## License and credits

ThinkLink is MIT licensed; see [LICENSE](LICENSE). The Explain editor includes a modified [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT), based on commit `0d0121807d4ba7ec50b87f70f2cfcb9dc8817a91`; its source and license are in `excalidraw-fork`. Third-party notices are in [`ui/explain/THIRD-PARTY-NOTICES.txt`](ui/explain/THIRD-PARTY-NOTICES.txt).
