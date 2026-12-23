import { getClaudeApi } from "@/features/claude/resume";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import type { ScreenLine } from "@/features/terminal/screen";
import type {
  AgentQuestion,
  ClaudeAsks,
  ClaudeKeys,
  ClaudeLook,
  ClaudeSeen,
} from "@/lib/tauri/claude";
import {
  fieldHolds,
  messageField,
  showsQuestion,
  showsReview,
  UNTOUCHED,
  type QuestionLook,
} from "./screen";

export type Passed =
  /** Claude has it. */
  | "done"
  /** It was no longer as the user saw it. Nothing was written. */
  | "changed"
  /** Something of the user stands in its field. Nothing was written. */
  | "unfinished"
  /** It asks something first. Nothing was written. */
  | "waiting"
  /** Its screen is not one that is known. Nothing was written. */
  | "unseen"
  /** Written here only in part, or not certain; its terminal shows it. */
  | "half"
  /** Claude Code would take it for a command. Nothing was written. */
  | "command"
  /** It has another answer than the user gave here. */
  | "different"
  /** Nothing can be written there from here. */
  | "notPossible";

/** What the user has chosen for a question; `own` is in their own words. */
export type GivenAnswer = { chosen: number[]; own: string | null };

export type AskedQuestions = Extract<ClaudeAsks, { kind: "questions" }>;

/** A press of keys, once the screen shows what they are for. */
type Step = { when: (screen: ScreenLine[]) => boolean; press: ClaudeKeys };

const POLL_MS = 50;
const SCREEN_MS = 3_000;
const RECORD_MS = 5_000;
/** Claude Code takes no answer in the first 0.2 seconds of a question. */
const SETTLE_MS = 300;
/** The keys 1 to 9 choose. */
const MAX_NUMBER = 9;

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const screenOf = (sessionId: string): ScreenLine[] =>
  getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId)?.screen() ??
  [];

/** The first thing that it gives, or null when that takes too long. */
async function waitFor<T>(
  look: () => T | null | false | Promise<T | null | false>,
  patience: number,
): Promise<T | null> {
  const end = Date.now() + patience;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() >= end) return null;
    await delay(POLL_MS);
  }
}

/** Says why it had to stop, or null when all was written. */
async function take(
  sessionId: string,
  seen: ClaudeSeen,
  typed: number,
  steps: Step[],
): Promise<"unseen" | "changed" | "half" | null> {
  let last = typed;
  for (const [index, { when, press }] of steps.entries()) {
    const isThere = await waitFor(() => when(screenOf(sessionId)), SCREEN_MS);
    if (!isThere) return index === 0 ? "unseen" : "half";
    const next = await getClaudeApi().type(sessionId, seen, last, press);
    if (next === null) return index === 0 ? "changed" : "half";
    last = next;
  }
  return null;
}

/** Text or answers can only be given to what the user has seen. */
async function lookAgain(
  sessionId: string,
  claude: string,
  process: string | null,
): Promise<(ClaudeLook & { process: string }) | "changed" | "notPossible"> {
  const look = await getClaudeApi().look(sessionId);
  if (!look || look.claude !== claude) return "changed";
  if (!look.canType || look.process === null) return "notPossible";
  if (process !== null && look.process !== process) return "changed";
  return { ...look, process: look.process };
}

/** Such as "/clear", also with something after it, but not "/tmp/x". */
const COMMAND = /^\s*\/[\p{L}\p{N}][^\s/]*(?:\s|$)/u;

/**
 * Enter after "@name" chooses a file, and after a backslash it begins a new
 * line. A space keeps both from happening.
 */
const asSent = (text: string) => text + (/(?:@\S*|\\)$/u.test(text) ? " " : "");

/** The same for "!", with which a shell command begins. */
const asMessage = (text: string) =>
  (text.startsWith("!") ? " " : "") + asSent(text);

/**
 * Sends what the user has written to the Claude session that they chose, as its
 * next message. With `since` it must still be where it was then.
 */
export async function passMessage(
  sessionId: string,
  text: string,
  to: { claude: string; process: string | null; since: number | null },
): Promise<Passed> {
  if (COMMAND.test(text)) return "command";
  const look = await lookAgain(sessionId, to.claude, to.process);
  if (typeof look === "string") return look;
  if (look.state === "blocked") return "waiting";
  if (to.since !== null && look.since !== to.since) return "changed";
  const field = messageField(screenOf(sessionId));
  if (field) return "unfinished";
  const seen = { claude: to.claude, process: look.process, since: to.since };
  const stopped = await take(sessionId, seen, look.typed, [
    {
      when: (screen) => messageField(screen) === "",
      press: { key: "text", text: asMessage(text) },
    },
    {
      when: (screen) => fieldHolds(messageField(screen), text),
      press: { key: "enter" },
    },
  ]);
  if (stopped) return stopped;
  // Enter can do something else, and something else can come in its place.
  const isSent = await waitFor(
    () => messageField(screenOf(sessionId)) === "",
    SCREEN_MS,
  );
  return isSent ? "done" : "half";
}

/** The keys for one of the questions, the way its screen goes with them. */
function stepsFor(
  question: AgentQuestion,
  { chosen, own }: GivenAnswer,
  isOnly: boolean,
): Step[] {
  const { multiSelect, options } = question;
  const last = options.length + 1;
  const at = (look: QuestionLook, press: ClaudeKeys): Step => ({
    when: (screen) => showsQuestion(screen, question, look, isOnly),
    press,
  });
  const text =
    own === null ? null : ({ key: "text", text: asSent(own) } as const);
  if (!multiSelect) {
    if (own === null || !text) {
      return [at(UNTOUCHED, { key: "digit", digit: chosen[0]! })];
    }
    return [
      at(UNTOUCHED, { key: "digit", digit: last }),
      at({ cursor: last, checked: [] }, text),
      at({ cursor: last, checked: [], own }, { key: "enter" }),
    ];
  }
  const numbers = own === null ? chosen : [...chosen, last];
  const steps = numbers.map((digit, index) =>
    at({ cursor: 1, checked: numbers.slice(0, index) }, { key: "digit", digit }),
  );
  const written = own === null ? {} : { own };
  if (text) steps.push(at({ cursor: 1, checked: numbers }, text));
  steps.push(
    at(
      { cursor: text ? last : 1, checked: numbers, ...written },
      { key: "tab" },
    ),
  );
  // From the options Tab goes on to the next question, but not from the text.
  if (isOnly || text) {
    steps.push(
      at({ cursor: "next", checked: numbers, ...written }, { key: "enter" }),
    );
  }
  return steps;
}

/** As Claude Code writes an answer down. */
export function wordsOfAnswer(
  { options }: AgentQuestion,
  { chosen, own }: GivenAnswer,
): string {
  const labels = chosen.map((number) => options[number - 1]!.label);
  return (own === null ? labels : [...labels, own]).join(", ");
}

/** Whether these can be answered from here, or only in their terminal. */
export const canAnswer = (look: ClaudeLook, { questions }: AskedQuestions) =>
  look.canType &&
  look.since !== null &&
  questions.length > 0 &&
  questions.every(
    ({ options, hasPreview }) =>
      !hasPreview && options.length > 0 && options.length < MAX_NUMBER,
  );

/** The spaces at the ends and how many there are do not matter. */
const evenly = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Gives the answers of the user to the questions that Claude has open. */
export async function passAnswers(
  sessionId: string,
  claude: string,
  asked: AskedQuestions,
  given: GivenAnswer[],
): Promise<Passed> {
  const look = await lookAgain(sessionId, claude, null);
  if (typeof look === "string") return look;
  const { questions, call } = asked;
  const isOpen = look.asks?.kind === "questions" && look.asks.call === call;
  if (!isOpen) return "changed";
  if (!canAnswer(look, asked)) return "notPossible";
  const ordered = given.map(({ chosen, own }) => ({
    chosen: [...chosen].sort((one, other) => one - other),
    own,
  }));
  const words = questions.map((question, index) =>
    wordsOfAnswer(question, ordered[index]!),
  );
  const isOnly = questions.length === 1;
  const steps = questions.flatMap((question, index) =>
    stepsFor(question, ordered[index]!, isOnly),
  );
  if (!isOnly) {
    steps.push({
      when: (screen) => showsReview(screen, questions, words),
      press: { key: "enter" },
    });
  }
  const seen = { claude, process: look.process, since: look.since };
  const isThere = () => steps[0]!.when(screenOf(sessionId));
  if (!(await waitFor(isThere, SCREEN_MS))) return "unseen";
  await delay(SETTLE_MS);
  const stopped = await take(sessionId, seen, look.typed, steps);
  if (stopped) return stopped;
  const result = await waitFor(
    () => getClaudeApi().answers(sessionId, claude, call),
    RECORD_MS,
  );
  if (!result) return "half";
  const isSame =
    !result.declined &&
    result.answers.length === words.length &&
    result.answers.every(
      (answer, index) => evenly(answer) === evenly(words[index]!),
    );
  return isSame ? "done" : "different";
}
