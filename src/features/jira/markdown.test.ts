import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdown";

const paragraph = (...children: ReturnType<typeof parseInline>) => ({
  kind: "paragraph",
  children,
});

describe("words in a line", () => {
  it("knows bold, code and links, also in each other", () => {
    expect(
      parseInline("See **the `code` of [this *page*](https://example.org/a)** now"),
    ).toEqual([
      "See ",
      {
        kind: "bold",
        children: [
          "the ",
          { kind: "code", text: "code" },
          " of ",
          {
            kind: "link",
            url: "https://example.org/a",
            children: ["this *page*"],
          },
        ],
      },
      " now",
    ]);
  });

  it("shows what is escaped as it is", () => {
    expect(
      parseInline(String.raw`\*\*a\*\* \[b\](c) \\ \` \_ \# 1\. \<b\> C:\dir`),
    ).toEqual(["**a** [b](c) \\ ` _ # 1. <b> C:\\dir"]);
  });

  it("takes code as it is, with as many marks as it needs", () => {
    expect(parseInline("`` a`b ``, `\\*`, `**x**`")).toEqual([
      { kind: "code", text: "a`b" },
      ", ",
      { kind: "code", text: "\\*" },
      ", ",
      { kind: "code", text: "**x**" },
    ]);
  });

  it.each(["**a", "a**", "[a", "[a]", "[a](", "[a](b c)", "`a", "a ``b`", "]("])(
    "leaves %s, which is not finished",
    (text) => expect(parseInline(text)).toEqual([text]),
  );

  it("begins a link at the last bracket", () => {
    expect(parseInline("[[a](https://example.org)")).toEqual([
      "[",
      { kind: "link", url: "https://example.org", children: ["a"] },
    ]);
  });

  it.each([
    ["https://example.org/a_(b)", "https://example.org/a_(b)"],
    [String.raw`https://example.org/a\)b`, "https://example.org/a)b"],
    ["HTTP://example.org", "HTTP://example.org"],
  ])("links to %s", (written, url) =>
    expect(parseInline(`[x](${written})`)).toEqual([
      { kind: "link", url, children: ["x"] },
    ]),
  );

  it.each([
    "javascript:alert(1)",
    "file:///etc/hosts",
    "data:text/html,x",
    "//example.org",
    "/browse/ABC-1",
    "https://",
  ])("does not link to %s", (url) =>
    expect(parseInline(`a [**b**](${url})`)).toEqual([
      "a ",
      { kind: "bold", children: ["b"] },
    ]),
  );

  it("breaks a line where there is one", () => {
    const parts = ["a", { kind: "break" }, "b"];
    expect(parseInline("a\nb")).toEqual(parts);
    expect(parseInline("a\\\nb")).toEqual(parts);
    expect(parseInline("a  \nb")).toEqual(parts);
  });

  it("does not take long for what is never finished", () => {
    const began = performance.now();
    for (const part of ["[", "**", "`", "[a](", "**[", "`a``"]) {
      parseInline(part.repeat(30_000));
    }
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});

describe("blocks", () => {
  it("knows headings, paragraphs and code", () => {
    expect(
      parseMarkdown(
        "# One\n\n### Three **b**\ntext\r\n\r\nmore\n\n```ts\n# a\n\n  **b**\n```\n#none",
      ),
    ).toEqual([
      { kind: "heading", level: 1, children: ["One"] },
      {
        kind: "heading",
        level: 3,
        children: ["Three ", { kind: "bold", children: ["b"] }],
      },
      paragraph("text"),
      paragraph("more"),
      { kind: "code", text: "# a\n\n  **b**" },
      paragraph("#none"),
    ]);
  });

  it("ends code only at a fence that is as long", () => {
    expect(parseMarkdown("````\n```\na\n```\n````\nb")).toEqual([
      { kind: "code", text: "```\na\n```" },
      paragraph("b"),
    ]);
    expect(parseMarkdown("```\na")).toEqual([{ kind: "code", text: "a" }]);
  });

  it("knows lists in lists, and what else is in an entry", () => {
    expect(
      parseMarkdown(
        [
          "- a",
          "  1. b",
          "  2. c",
          "- d",
          "",
          "  e",
          "",
          "  ```",
          "  - f",
          "  ```",
          "",
          "3. g",
          "10. h",
          "    - i",
        ].join("\n"),
      ),
    ).toEqual([
      {
        kind: "list",
        start: null,
        items: [
          [
            paragraph("a"),
            {
              kind: "list",
              start: 1,
              items: [[paragraph("b")], [paragraph("c")]],
            },
          ],
          [paragraph("d"), paragraph("e"), { kind: "code", text: "- f" }],
        ],
      },
      {
        kind: "list",
        start: 3,
        items: [
          [paragraph("g")],
          [
            paragraph("h"),
            { kind: "list", start: null, items: [[paragraph("i")]] },
          ],
        ],
      },
    ]);
  });

  it("marks once what stands in a row and cannot be shown", () => {
    const marker = "[[jira:unsupported]]";
    expect(
      parseMarkdown(
        `a\n${marker}\n\n${marker}\n\n- b\n\n  ${marker}\n\n\\[\\[jira:unsupported\\]\\]\n\nin ${marker}`,
      ),
    ).toEqual([
      paragraph("a"),
      { kind: "unsupported" },
      {
        kind: "list",
        start: null,
        items: [[paragraph("b"), { kind: "unsupported" }]],
      },
      paragraph(marker),
      paragraph(`in ${marker}`),
    ]);
  });

  it("has nothing for nothing", () => {
    expect(parseMarkdown(" \n\n")).toEqual([]);
  });
});
