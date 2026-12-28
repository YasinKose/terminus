import type { Edge } from "@/features/panes/model";
import type { TerminalChoice } from "@/features/profiles/profileModel";
import type { ShortcutCommandId } from "@/features/settings/shortcutModel";
import i18n from "@/i18n";
import type { TFunction } from "i18next";

export type CommandDefinition = {
  id: ShortcutCommandId | string;
  label: string;
  keywords?: string[];
  /** It does something to a terminal in sight, and nothing when there is none. */
  needsTerminal?: true;
  run: () => void | Promise<void>;
};

export type CommandContext = {
  openSettings: () => void;
  toggleSidebar: () => void;
  toggleFocus: () => void;
  toggleZen: () => void;
  toggleEditor: () => void;
  toggleJira: () => void;
  toggleGitPanel: () => void;
  toggleSnippetsPanel: () => void;
  toggleTasksPanel: () => void;
  toggleTmuxPanel: () => void;
  openPalette: () => void;
  newWorkspace: () => void | Promise<void>;
  /** Without a profile, the default one. */
  newTerminal: (profileId?: string | null) => void | Promise<void>;
  newTerminalChoices: TerminalChoice[];
  splitHorizontal: () => void | Promise<void>;
  splitVertical: () => void | Promise<void>;
  closePane: () => void;
  stopTerminal: () => void;
  stopWorkspace: () => void;
  continueTerminal: () => void | Promise<void>;
  hidePane: () => void | Promise<void>;
  toggleWaiting: () => void;
  answerQuestions: () => void;
  nextWaiting: () => void | Promise<void>;
  previousTerminal: () => void | Promise<void>;
  findInTerminal: () => void;
  findInTerminals: () => void;
  askForTerminal: () => void;
  goToCommand: (direction: "previous" | "next") => void;
  focusNeighborPane: (side: Edge) => void | Promise<void>;
  nextWorkspace: () => void | Promise<void>;
  prevWorkspace: () => void | Promise<void>;
  selectProject: (projectId: string) => void | Promise<void>;
  selectWorkspace: (workspaceId: string) => void | Promise<void>;
  projects: { id: string; displayName: string }[];
  workspaces: { id: string; name: string; projectId: string }[];
  activeProjectId: string | null;
};

export function buildCommands(
  ctx: CommandContext,
  t: TFunction = i18n.t.bind(i18n),
): CommandDefinition[] {
  const base: CommandDefinition[] = [
    {
      id: "commandPalette",
      label: t("commands.commandPalette"),
      run: () => ctx.openPalette(),
    },
    {
      id: "openSettings",
      label: t("commands.openSettings"),
      keywords: ["preferences"],
      run: () => ctx.openSettings(),
    },
    {
      id: "toggleSidebar",
      label: t("commands.toggleSidebar"),
      run: () => ctx.toggleSidebar(),
    },
    {
      id: "toggleFocus",
      label: t("commands.toggleFocus"),
      needsTerminal: true,
      run: () => ctx.toggleFocus(),
    },
    {
      id: "toggleZen",
      label: t("commands.toggleZen"),
      keywords: ["zen", "sidebar", "distraction"],
      run: () => ctx.toggleZen(),
    },
    {
      id: "toggleEditor",
      label: t("commands.toggleEditor"),
      keywords: ["file", "code", "edit"],
      run: () => ctx.toggleEditor(),
    },
    {
      id: "toggleJira",
      label: t("commands.toggleJira"),
      keywords: ["issues", "tickets", "sprint", "atlassian"],
      run: () => ctx.toggleJira(),
    },
    {
      id: "toggleGitPanel",
      label: t("commands.toggleGitPanel"),
      keywords: ["source control", "scm", "commit"],
      run: () => ctx.toggleGitPanel(),
    },
    {
      id: "toggleSnippetsPanel",
      label: t("commands.toggleSnippetsPanel"),
      keywords: ["snippet", "makefile", "insert"],
      run: () => ctx.toggleSnippetsPanel(),
    },
    {
      id: "toggleTasksPanel",
      label: t("commands.toggleTasksPanel"),
      keywords: ["board", "todo", "kanban"],
      run: () => ctx.toggleTasksPanel(),
    },
    {
      id: "toggleTmuxPanel",
      label: t("commands.toggleTmuxPanel"),
      keywords: ["attach", "session", "mux"],
      run: () => ctx.toggleTmuxPanel(),
    },
    {
      id: "newWorkspace",
      label: t("commands.newWorkspace"),
      run: () => ctx.newWorkspace(),
    },
    {
      id: "newTerminal",
      label: t("commands.newTerminal"),
      run: () => ctx.newTerminal(),
    },
    ...ctx.newTerminalChoices.map(({ profileId, name }) => ({
      id: `newTerminal:${profileId ?? ""}`,
      label: t("commands.newTerminalWith", { name }),
      keywords: ["profile", "shell"],
      run: () => ctx.newTerminal(profileId),
    })),
    {
      id: "splitHorizontal",
      label: t("commands.splitHorizontal"),
      run: () => ctx.splitHorizontal(),
    },
    {
      id: "splitVertical",
      label: t("commands.splitVertical"),
      run: () => ctx.splitVertical(),
    },
    {
      id: "findInTerminal",
      label: t("commands.findInTerminal"),
      keywords: ["search"],
      needsTerminal: true,
      run: () => ctx.findInTerminal(),
    },
    {
      id: "findInTerminals",
      label: t("commands.findInTerminals"),
      keywords: ["search", "everywhere"],
      run: () => ctx.findInTerminals(),
    },
    {
      id: "askForTerminal",
      label: t("commands.askForTerminal"),
      keywords: ["claude", "find", "go to"],
      run: () => ctx.askForTerminal(),
    },
    {
      id: "prevCommand",
      label: t("commands.prevCommand"),
      keywords: ["jump", "prompt", "question"],
      needsTerminal: true,
      run: () => ctx.goToCommand("previous"),
    },
    {
      id: "nextCommand",
      label: t("commands.nextCommand"),
      keywords: ["jump", "prompt", "question"],
      needsTerminal: true,
      run: () => ctx.goToCommand("next"),
    },
    {
      id: "focusPaneLeft",
      label: t("commands.focusPaneLeft"),
      keywords: ["pane", "left"],
      needsTerminal: true,
      run: () => ctx.focusNeighborPane("left"),
    },
    {
      id: "focusPaneRight",
      label: t("commands.focusPaneRight"),
      keywords: ["pane", "right"],
      needsTerminal: true,
      run: () => ctx.focusNeighborPane("right"),
    },
    {
      id: "focusPaneUp",
      label: t("commands.focusPaneUp"),
      keywords: ["pane", "up"],
      needsTerminal: true,
      run: () => ctx.focusNeighborPane("top"),
    },
    {
      id: "focusPaneDown",
      label: t("commands.focusPaneDown"),
      keywords: ["pane", "down"],
      needsTerminal: true,
      run: () => ctx.focusNeighborPane("bottom"),
    },
    {
      id: "closePane",
      label: t("commands.closePane"),
      run: () => ctx.closePane(),
    },
    {
      id: "stopTerminal",
      label: t("commands.stopTerminal"),
      keywords: ["pause", "suspend", "memory", "ram", "close"],
      needsTerminal: true,
      run: () => ctx.stopTerminal(),
    },
    {
      id: "stopWorkspace",
      label: t("commands.stopWorkspace"),
      keywords: ["pause", "suspend", "memory", "ram", "close"],
      needsTerminal: true,
      run: () => ctx.stopWorkspace(),
    },
    {
      id: "continueTerminal",
      label: t("commands.continueTerminal"),
      keywords: ["resume", "start", "claude", "stopped"],
      needsTerminal: true,
      run: () => ctx.continueTerminal(),
    },
    {
      id: "hidePane",
      label: t("commands.hidePane"),
      keywords: ["background", "eye"],
      needsTerminal: true,
      run: () => ctx.hidePane(),
    },
    {
      id: "nextWaiting",
      label: t("commands.nextWaiting"),
      keywords: ["blocked", "question", "attention"],
      run: () => ctx.nextWaiting(),
    },
    {
      id: "toggleWaiting",
      label: t("commands.toggleWaiting"),
      keywords: ["bell", "attention", "notifications", "agents", "waiting"],
      run: () => ctx.toggleWaiting(),
    },
    {
      id: "answerQuestions",
      label: t("commands.answerQuestions"),
      keywords: ["claude", "agents", "waiting", "reply"],
      run: () => ctx.answerQuestions(),
    },
    {
      id: "previousTerminal",
      label: t("commands.previousTerminal"),
      keywords: ["back", "last"],
      run: () => ctx.previousTerminal(),
    },
    {
      id: "nextWorkspace",
      label: t("commands.nextWorkspace"),
      run: () => ctx.nextWorkspace(),
    },
    {
      id: "prevWorkspace",
      label: t("commands.prevWorkspace"),
      run: () => ctx.prevWorkspace(),
    },
  ];

  for (const p of ctx.projects) {
    base.push({
      id: `project:${p.id}`,
      label: t("commands.goToProject", { name: p.displayName }),
      keywords: [p.displayName],
      run: () => ctx.selectProject(p.id),
    });
  }

  const projectWorkspaces = ctx.activeProjectId
    ? ctx.workspaces.filter((w) => w.projectId === ctx.activeProjectId)
    : ctx.workspaces;
  for (const w of projectWorkspaces) {
    base.push({
      id: `workspace:${w.id}`,
      label: t("commands.goToWorkspace", { name: w.name }),
      keywords: [w.name],
      run: () => ctx.selectWorkspace(w.id),
    });
  }

  return base;
}

export function filterCommands(
  commands: CommandDefinition[],
  query: string,
): CommandDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter((c) => {
    if (c.label.toLowerCase().includes(q)) return true;
    return (c.keywords ?? []).some((k) => k.toLowerCase().includes(q));
  });
}
