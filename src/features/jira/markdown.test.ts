import { describe, expect, it } from "vitest";
import pairs from "../../../src-tauri/tests/fixtures/jira_markdown.json";
import { parseInline, parseMarkdown, type Inline } from "./markdown";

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

  it("never puts more than a link and bold into each other", () => {
    const depthOf = (parts: Inline[]): number =>
      Math.max(
        0,
        ...parts.map((part) =>
          typeof part === "string" || !("children" in part)
            ? 0
            : 1 + depthOf(part.children),
        ),
      );
    const end = "](https://example.org)";
    for (const text of [
      `${"**[".repeat(500)}a${`${end}**`.repeat(500)}`,
      `${"[**".repeat(500)}a${`**${end}`.repeat(500)}`,
      `**a [b** c${end} `.repeat(500),
      `[a **b${end} c** `.repeat(500),
    ]) {
      expect(depthOf(parseInline(text))).toBeLessThanOrEqual(2);
    }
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
      { kind: "code", language: "ts", text: "# a\n\n  **b**" },
      paragraph("#none"),
    ]);
  });

  it("ends code only at a fence that is as long", () => {
    expect(parseMarkdown("````\n```\na\n```\n````\nb")).toEqual([
      { kind: "code", language: "", text: "```\na\n```" },
      paragraph("b"),
    ]);
    expect(parseMarkdown("```\na")).toEqual([
      { kind: "code", language: "", text: "a" },
    ]);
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
          "9. g",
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
          [paragraph("d"), paragraph("e"), { kind: "code", language: "", text: "- f" }],
        ],
      },
      {
        kind: "list",
        start: 9,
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

  it("puts only so many lists into each other", () => {
    const depthOf = (text: string) => {
      let blocks = parseMarkdown(text);
      let depth = 0;
      for (; blocks[0]?.kind === "list"; depth += 1) blocks = blocks[0].items[0];
      return { depth, rest: blocks };
    };
    expect(depthOf(`${"- ".repeat(20)}a`)).toEqual({
      depth: 20,
      rest: [paragraph("a")],
    });
    // Nothing is lost, it is only not a list any more.
    expect(depthOf(`${"- ".repeat(22)}a`)).toEqual({
      depth: 20,
      rest: [paragraph("- - a")],
    });
    expect(depthOf("1. - ".repeat(50_000)).depth).toBe(20);
    expect(depthOf("- ".repeat(50_000)).depth).toBe(20);
  });

  it("keeps lines apart that are too deep for a list", () => {
    const lines = [0, 1, 2].map(
      (more) => `${" ".repeat(40 + more * 2)}- ${more}`,
    );
    const text = `${"- ".repeat(20)}a\n${lines.join("\n")}`;
    let blocks = parseMarkdown(text);
    while (blocks[0]?.kind === "list") blocks = blocks[0].items[0];
    const br = { kind: "break" } as const;
    expect(blocks).toEqual([
      paragraph("a"),
      paragraph("- 0", br, "- 1", br, "- 2"),
    ]);
  });

  it("does not take long for what only wants to be slow", () => {
    const deep = Array.from(
      { length: 3_000 },
      (_, depth) => `${"  ".repeat(depth)}- a`,
    ).join("\n");
    const spaces = " ".repeat(100_000);
    const slow = [
      deep,
      `# ${spaces}\u2028`,
      `\` ${"a".repeat(100_000)}\``,
      `\`${spaces}a\``,
    ];
    for (const text of slow) {
      const began = performance.now();
      parseMarkdown(text);
      expect(performance.now() - began).toBeLessThan(1_000);
    }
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

  it("begins another list where the numbers do not go on", () => {
    const list = (start: number, ...items: string[]) => ({
      kind: "list",
      start,
      items: items.map((item) => [paragraph(item)]),
    });
    expect(parseMarkdown("2. a\n3. b\n7. c\n1. d\n1. e")).toEqual([
      list(2, "a", "b"),
      list(7, "c"),
      list(1, "d"),
      list(1, "e"),
    ]);
  });

  it("knows tables", () => {
    const table = (head: string[], ...rows: string[][]) => {
      const cells = (texts: string[]) =>
        texts.map((text) => (text ? [text] : []));
      return { kind: "table", head: cells(head), rows: rows.map(cells) };
    };
    expect(
      parseMarkdown(
        "|a|  b | \n|:--|--:|\n| c \\| d | |\n| e | f | g |\n|h|\ntext\n\n- | i |\n  | --- |",
      ),
    ).toEqual([
      // A row can be longer or shorter than the first one.
      table(["a", "b"], ["c | d", ""], ["e", "f", "g"], ["h"]),
      paragraph("text"),
      { kind: "list", start: null, items: [[table(["i"])]] },
    ]);
  });

  it.each([
    ["has no second line", "| a | b |"],
    ["has no line below its head", "| a | b |\n| c | d |"],
    ["has another number of columns there", "| a | b |\n| --- |"],
    ["does not end its lines", "| a | b\n| --- | --- |"],
    ["begins without a line", "a | b\n--- | ---"],
    ["stands in a paragraph", "text\n| a |\n| --- |"],
  ])("leaves a table as text that %s", (_, text) => {
    const [first, ...others] = text.split("\n");
    expect(parseMarkdown(text)).toEqual([
      paragraph(
        first,
        ...others.flatMap((line) => [{ kind: "break" } as const, line]),
      ),
    ]);
  });

  it("does not take long for a table that is none", () => {
    const began = performance.now();
    for (const part of ["|", "| ", "|-", "|:-", "| - ", "\\|"]) {
      const line = part.repeat(30_000);
      parseMarkdown(`${line}|\n${line}`);
      parseMarkdown(`${line}|\n${line}|\n${line}|x`);
    }
    parseMarkdown("| a |\n".repeat(30_000));
    expect(performance.now() - began).toBeLessThan(2_000);
  });

  it("has nothing for nothing", () => {
    expect(parseMarkdown(" \n\n")).toEqual([]);
  });
});

/** The other half of the test of the same file in `src-tauri/src/jira/adf.rs`. */
describe("what Rust writes", () => {
  it.each(pairs.texts)("draws $text as it was", ({ text, markdown }) => {
    const lines = parseMarkdown(markdown).flatMap((block) => {
      if (block.kind !== "paragraph") return [block.kind];
      const words = block.children.map((part) => {
        if (typeof part === "string") return part;
        return part.kind === "break" ? "\n" : part.kind;
      });
      return words.join("");
    });
    expect(lines).toEqual([text]);
  });

  it.each(pairs.documents)("draws $name", ({ markdown, drawn }) => {
    expect(parseMarkdown(markdown)).toEqual(drawn);
  });
});
