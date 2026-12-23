import { detectDesktopPlatform } from "@/platform/detection";

const SHORT_NAMES: Record<string, string> = { "Claude Code": "Claude" };

/** Agents put a changing mark, such as a spinner, before their title. */
export function stripTitleDecoration(title: string): string {
  return title.replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
}

const WINDOWS_TITLE =
  /^(?:[^:]{1,40}: )?(?:[a-z]:[\\/]|Windows PowerShell$)/i;

/**
 * Titles that shells set: a folder, "user@host: folder" or the command; on
 * Windows also the program, such as "Administrator: C:\Windows\…\cmd.exe".
 */
function isShellTitle(title: string, program: string): boolean {
  const command = program.split(" ")[0]?.toLowerCase() ?? "";
  return (
    /^[~/]/.test(title) ||
    /^[^\s@]+@[^\s:]+:/.test(title) ||
    (detectDesktopPlatform() === "windows" && WINDOWS_TITLE.test(title)) ||
    title.toLowerCase().split(/\s/)[0] === command
  );
}

/** What an agent says it works on, if it says so. */
export function agentTopic(
  program: string,
  title: string | null,
): string | null {
  const topic = stripTitleDecoration(title ?? "");
  const isName = topic.toLowerCase() === program.toLowerCase();
  return !topic || isName || isShellTitle(topic, program) ? null : topic;
}

/** "Claude · Refund flow", so several agents can be told apart. */
export function agentTitle(program: string, title: string | null): string {
  const topic = agentTopic(program, title);
  return topic ? `${SHORT_NAMES[program] ?? program} · ${topic}` : program;
}
