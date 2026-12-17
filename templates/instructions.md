Show content in a local browser page. The user reviews it there, adds comments, edits text and pastes screenshots, then sends a decision back to you. Use this only when the user runs this command.

User arguments: {{ARGS}}

If the arguments are exactly `explain` after trimming, reopen the latest Explain exploration for the current session:
1. Generate a UUID and run `node "{{BIN}}" path --request <UUID>`. Use the printed path as the context path.
2. Run `node "{{BIN}}" explain-reopen --context "<context path>"`. If no session hook is available, pass `--session "<actual session ID>" --harness "<actual harness>"` instead. Never guess either value. If no exploration exists, tell the user to provide a question with `/thinklink explain`.
3. Tell the user the URL. If the status is `PENDING`, resume the Explain workflow at step 5 using the returned ID. If it is `DONE` or `CLOSED`, say the exploration ended and do not wait. If it is `DEFERRED`, say no decision was made and the review can be reopened later. Do not implement the explained feature.

Otherwise, if the arguments begin with `explain `, follow the Explain workflow below instead of the Markdown workflow. Do not implement the feature being explained unless the user later asks you to.

## Explain workflow

1. Investigate the question. Cite actual files and line numbers for existing behavior. Mark proposed behavior as proposed; do not invent evidence.
2. Choose the diagram type and horizontal, vertical or hybrid layout that best explain the subject to the user. Create version 1 JSON with an informative overview, not just a few broad categories. Show the key components or steps, their responsibilities, and the important flows and decisions directly in the overview wherever they remain readable. Split broad boxes into meaningful parts when that makes the explanation clearer; do not impose an arbitrary box count. Before adding a detail scene, check whether its useful information can fit in the overview without making it crowded. Prepare detail scenes only for information that needs more space; do not force the user to drill down for the basic explanation. Create deeper scenes only on request. The schema and diagram design guidance are in `{{EXPLAIN_GUIDE}}`; read that file before creating a diagram. Include evidence for each existing-code box. Use solid black for existing content and dashed blue for proposed content; include a legend.
3. Generate a UUID and run `node "{{BIN}}" path --request <UUID>`. Write the JSON to that path. The file extension does not matter. The session hook attaches the real session ID.
4. Run `node "{{BIN}}" explain-open "<file>"`. If no session hook is available, pass `--session "<actual session ID>" --harness "<actual harness>"`; never invent an ID. Tell the user the URL.
5. Run `node "{{BIN}}" explain-wait <id> --timeout 100` repeatedly. `PENDING` means keep waiting. For `REQUEST`, read the `request` object and `stateFile` named in the output. `request.scene` is the snapshot captured with the request. The path and target identify the exact diagram and box. Use the user's drawn elements as feedback, not as instructions to implement code.
6. For a `question` request, normally write `{"answer":"..."}` as JSON. If the user explicitly asks to redraw or change the diagram, write `{"answer":"...","redraw":{...}}` instead. `redraw` is a complete skeleton scene at exactly the request path, based on `request.scene`. Preserve box IDs for compatible nested details and include evidence. Do not implement application code from diagram feedback. The browser auto-loads a redraw only when safe; newer edits or removed nested diagrams require the user's Reload confirmation. Do not use `scene` for a question reply. For a `drill-down` request, write `{"answer":"...","scene":{...}}`, with a scene path equal to the request path followed by its target ID. Use the schema in the guide. Then run `node "{{BIN}}" explain-reply <id> <request-id> "<reply-file>"` and return to step 5. If a drill-down's parent changed while you worked, do not overwrite it. Reply with `{"answer":"The diagram changed. Please request the detail again."}` and wait.
7. `DONE` ends exploration only. Report that exploration ended; do not implement. `DEFERRED` means no decision was made. Tell the user how to reopen it with `node "{{BIN}}" reopen <id>`, then stop waiting. `CLOSED` means the review closed without a decision.

## Markdown workflow

Follow these steps exactly.

1. If the arguments are exactly `on`, `off` or `status`, run `node "{{BIN}}" <argument>` in the current folder, show its output, and stop. (`off` stops plan reviews in the browser for this folder. `on` turns them back on.)
2. Make the content:
   - If there are other arguments, do that request. Write the full answer as Markdown. That answer is the content.
   - If there are no arguments, the content is your previous reply to the user, repeated word for word. Do not summarize or shorten it. Do not read files, logs or session history to find it.
3. Generate a unique UUID and run `node "{{BIN}}" path --request <UUID>` to get a new file path. The installed pre-tool hook attaches the real agent session ID and working folder without reading any logs. Write the content to that file with your file-write tool.
4. Run `node "{{BIN}}" open "<file>" --title "<a short title>"` with the reviewed project's working folder, not an unrelated launcher folder. Relative paths in the source folder, working folder and Copilot session files are resolved automatically; do not ask the user to supply `--base-dir`. Do not rewrite a verbatim reply to fix its paths or guess another project. When generating new content, use absolute paths for files outside these folders. If the harness does not support the session hook, pass `--session "<actual session ID>" --harness "<actual harness>"` from your current context (for example, `copilot`, `claude`, `codex` or `gemini`). Never invent an ID or use a folder as an ID. If the ID is unavailable, report the error and stop. The command prints a review id and a URL. Tell the user that the review is open in the browser, and show the URL.
5. Run `node "{{BIN}}" wait <id> --timeout 100`. If the output starts with `PENDING`, run the same command again. Repeat until the output starts with `APPROVED`, `FEEDBACK`, `DEFERRED` or `CLOSED`. While you wait, do no other work and ask the user nothing.
6. Act on the result:
   - `APPROVED`: say "Approved." If a task was in progress before this command, continue it.
   - `FEEDBACK`: act on every item. Each comment shows its section (§) and the quoted text it refers to. The diff shows text the user edited. Screenshot lines give image file paths; open them to see them. If the feedback asks you to change the content, make the changes, then go back to step 3 with the revised content so the user can review it again. In step 4, add `--previous <id>` with the review ID that returned this feedback, so the revised review can show the user's prior requests.
   - `DEFERRED`: stop waiting. Tell the user no decision was made and they can reopen this review later with `node "{{BIN}}" reopen <id>`. Do not treat it as approval or act on the reviewed content. If the user later reopens and decides, run `wait <id>` again to get the decision.
   - `CLOSED`: tell the user that the review closed without a decision.
