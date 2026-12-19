import fs from "node:fs";
import path from "node:path";

import React from "react";
import { render } from "@testing-library/react";

import { Markdown, MarkdownTextarea } from "./markdown";

beforeAll(() => {
  // The page loads /shared.js as a classic script, so run it the same way.
  const shared = path.resolve(__dirname, "../../ui/shared.js");
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(shared, "utf8"))();
});

it("renders sidebar Markdown safely with the review page renderer", () => {
  const { container } = render(
    <Markdown
      text={"**Bold** and `code`\n\n- item\n\n<img src=x onerror=alert(1)>"}
    />,
  );
  expect(container.querySelector("strong")?.textContent).toBe("Bold");
  expect(container.querySelector("code")?.textContent).toBe("code");
  expect(container.querySelector("li")?.textContent).toBe("item");
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
});

it("highlights the question box text in place without a separate preview", () => {
  const { container } = render(
    <MarkdownTextarea value="Why is **this** box here?" onChange={() => {}} />,
  );
  expect(container.querySelector("textarea")?.value).toBe(
    "Why is **this** box here?",
  );
  expect(container.querySelector(".md-b")?.textContent).toBe("this");
  expect(container.querySelector("[aria-hidden]")?.textContent).toBe(
    "Why is **this** box here?",
  );
});
