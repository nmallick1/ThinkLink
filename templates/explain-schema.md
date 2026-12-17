# Explain diagram JSON

## Diagram design

Choose the visual form that makes the answer easiest to understand. Use a
flowchart for steps and decisions, a data-flow diagram for data moving between
actors, processes and stores, a system diagram for components and their
relationships, or another suitable form. Combine forms when that makes the
explanation clearer. Choose separately for each scene; a detail need not use
the same form as the overview.

Choose a horizontal, vertical or hybrid layout based on the content. Use the
available canvas space to make the reading order, direction and relationships
clear, not to pack everything into a small area. Group related items, leave
space between them, avoid overlapping boxes and crossing arrows where practical,
and keep labels readable. Use short labels and brief notes where they clarify
the picture. Label flows or connections when their meaning is not obvious.

Make the overview useful on its own. Show the important components or steps,
their responsibilities, and the flows and decisions that answer the question.
Do not compress distinct parts into a few generic boxes merely to keep the
overview short. Split broad boxes where the resulting parts explain the subject
more clearly, using as many boxes as the content needs without a fixed quota.
Before moving information to a detail scene, check whether it can fit clearly
in the overview. Use drill-down when the extra detail would make the scene
crowded, not for the basic explanation. Detail scenes are optional and can be
requested later.

Use the supported shapes and arrows to express the chosen form; do not imply
that a shape has a formal meaning it does not have. Make arrow direction match
the relationship shown. Distinguish observed behavior from proposals, and do
not invent relationships or evidence. Check each scene's coordinates and
bindings before opening the review; layout is authored by the agent, not
automatically arranged.

Leave space around the content, including above headings for the editor
toolbar. Keep standalone text short or use explicit line breaks so it fits
the canvas. Size boxes to fit their labels.

The editor defaults to Architect sloppiness, Round edges and Small (16 px)
text, including box labels. Omit these style properties to use the defaults.
Set explicit values only when the diagram needs them, such as larger headings.
Saved elements and explicit styles are not changed.

## Schema

The agent creates a JSON object with `version: 1`, a `title`, and a `scenes` array.
Each scene has a path of parent box IDs. The overview path is `[]`. A detail
for box `process` in the overview has path `["process"]`. IDs are unique
within a scene and use letters, digits, `_`, `-` or `.`.

Scenes supplied by the agent use `format: "skeleton"` and Excalidraw element
skeletons. Give each element an explicit ID. Use rectangles, diamonds or
ellipses for boxes. Give boxes coordinates, dimensions and a short label.
Add `arrow` elements with `start` and `end` IDs so arrows stay bound to boxes.
Set the start position and relative points to match the box positions.
Do not use cross-level arrows: each scene is separate.

Add `evidence` keyed by box ID. Each entry is an array of objects with `label`
and `ref`. Use exact file paths and line numbers when available. Evidence is
displayed as text; it is not opened automatically. Do not fabricate citations.

```json
{
  "version": 1,
  "title": "Example flow",
  "scenes": [
    {
      "path": [],
      "format": "skeleton",
      "elements": [
        { "type": "rectangle", "id": "input", "x": 40, "y": 120, "width": 180, "height": 100, "label": { "text": "Question" }, "strokeColor": "#1e1e1e", "backgroundColor": "#ffffff", "fillStyle": "solid", "strokeStyle": "solid" },
        { "type": "rectangle", "id": "process", "x": 340, "y": 120, "width": 220, "height": 100, "label": { "text": "Explain" }, "strokeColor": "#1971c2", "backgroundColor": "#e7f5ff", "fillStyle": "solid", "strokeStyle": "dashed" },
        { "type": "arrow", "id": "edge", "x": 220, "y": 170, "points": [[0, 0], [120, 0]], "start": { "id": "input" }, "end": { "id": "process" } },
        { "type": "text", "id": "legend", "x": 40, "y": 280, "text": "Solid black: existing. Dashed blue: proposed." }
      ],
      "evidence": { "input": [{ "label": "Request handler", "ref": "Q:\\project\\src\\handler.js:42" }] }
    },
    {
      "path": ["process"],
      "format": "skeleton",
      "elements": [
        { "type": "rectangle", "id": "detail", "x": 80, "y": 100, "width": 220, "height": 100, "label": { "text": "Find evidence" } }
      ],
      "evidence": {}
    }
  ]
}
```

For a drill-down reply, `scene` is one scene object, not a complete document.
`path` must append the target ID to the request path. Use the request's saved
scene snapshot for context. A reply without `scene` reports an answer or error
without changing the diagram. Ordinary question replies are answer-only.

When the user explicitly asks to redraw or change the diagram, reply with
`{"answer":"Updated layout ready.","redraw":{...}}`. `redraw` is one complete
skeleton scene, at the exact request path, not a document or a partial patch.
Use `request.scene` as the starting point. Keep IDs for boxes whose nested
details remain useful. Include the replacement scene's evidence. Do not use
`scene` in a question reply and do not implement application code.

A redraw is staged until the browser applies it. Unchanged scenes reload
automatically. If newer edits exist, the browser offers **Reload diagram** and
asks before replacing them. Removing boxes with nested details also requires
confirmation; compatible details, comments and replies are retained.
Revision checks prevent other tabs from silently overwriting newer edits.

The browser saves edits as full Excalidraw elements. The agent can inspect them
in the request snapshot and in the `stateFile` printed by `explain-wait`. Do not
hand-edit the state file. The initial agent diagram is saved separately as
`explain-original.json` in the review folder. The entire saved state is limited
to 10 MB and an exploration to 100 requests. Reviews follow the normal retention
policy.
