const SHORT_NAMES: Record<string, string> = { "Claude Code": "Claude" };

/** Agents put a changing mark, such as a spinner, before their title. */
export function stripTitleDecoration(title: string): string {
  return title.replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
}

/** Titles that shells set: a folder, "user@host: folder" or the command. */
function isShellTitle(title: string, program: string): boolean {
  const command = program.split(" ")[0]?.toLowerCase() ?? "";
  return (
    /^[~/]/.test(title) ||
    /^[^\s@]+@[^\s:]+:/.test(title) ||
    title.toLowerCase().split(/\s/)[0] === command
  );
}

/** "Claude · Refund flow", so several agents can be told apart. */
export function agentTitle(program: string, title: string | null): string {
  const topic = stripTitleDecoration(title ?? "");
  if (!topic || isShellTitle(topic, program)) return program;
  return `${SHORT_NAMES[program] ?? program} · ${topic}`;
}
