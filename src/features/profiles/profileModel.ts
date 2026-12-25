import type { ProfileRecord } from "@/lib/tauri/contracts";
import i18n from "@/i18n";
import { detectDesktopPlatform } from "@/platform/detection";

export type ProfileDraft = {
  id?: string;
  name: string;
  executable: string | null;
  args: string[];
  env: Record<string, string>;
  cwdOverride: string | null;
  isDefault: boolean;
};

export type ProfileValidationError =
  | { field: "name"; message: string }
  | { field: "executable"; message: string }
  | { field: "args"; message: string }
  | { field: "env"; message: string }
  | { field: "cwdOverride"; message: string }
  | { field: "isDefault"; message: string };

export type ProfileValidationResult =
  | { ok: true; record: ProfileRecord }
  | { ok: false; errors: ProfileValidationError[] };

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const isAbsolute = (path: string) =>
  detectDesktopPlatform() === "windows"
    ? /^(?:[a-z]:[\\/]|\\\\)/i.test(path)
    : path.startsWith("/");

export function parseArgsJson(argsJson: string): string[] {
  const parsed: unknown = JSON.parse(argsJson);
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
    throw new Error("args must be a JSON string array");
  }
  return parsed;
}

export function parseEnvJson(envJson: string): Record<string, string> {
  const parsed: unknown = JSON.parse(envJson);
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Object.entries(parsed as Record<string, unknown>).every(
      ([k, v]) => typeof k === "string" && typeof v === "string",
    )
  ) {
    throw new Error("env must be a JSON object of string key/value pairs");
  }
  return parsed as Record<string, string>;
}

export function draftFromRecord(record: ProfileRecord): ProfileDraft {
  return {
    id: record.id,
    name: record.name,
    executable: record.executable,
    args: parseArgsJson(record.argsJson),
    env: parseEnvJson(record.envJson),
    cwdOverride: record.cwdOverride,
    isDefault: record.isDefault,
  };
}

export function validateProfileDraft(draft: ProfileDraft): ProfileValidationResult {
  const errors: ProfileValidationError[] = [];
  const name = draft.name.trim();
  if (!name) {
    errors.push({
      field: "name",
      message: i18n.t("settings.profiles.validation.nameRequired"),
    });
  }

  if (draft.executable !== null) {
    const exe = draft.executable.trim();
    if (!exe) {
      errors.push({
        field: "executable",
        message: i18n.t("settings.profiles.validation.executableEmpty"),
      });
    }
  }

  if (!Array.isArray(draft.args) || !draft.args.every((a) => typeof a === "string")) {
    errors.push({
      field: "args",
      message: i18n.t("settings.profiles.validation.argsInvalid"),
    });
  }

  for (const [key, value] of Object.entries(draft.env)) {
    if (!ENV_KEY.test(key)) {
      errors.push({
        field: "env",
        message: i18n.t("settings.profiles.validation.envKeyInvalid", { key }),
      });
    }
    if (typeof value !== "string") {
      errors.push({
        field: "env",
        message: i18n.t("settings.profiles.validation.envValueInvalid", {
          key,
        }),
      });
    }
  }

  if (draft.cwdOverride !== null) {
    const cwd = draft.cwdOverride.trim();
    if (!cwd) {
      errors.push({
        field: "cwdOverride",
        message: i18n.t("settings.profiles.validation.cwdEmpty"),
      });
    } else if (!isAbsolute(cwd)) {
      errors.push({
        field: "cwdOverride",
        message: i18n.t("settings.profiles.validation.cwdAbsolute"),
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const id = draft.id?.trim() || crypto.randomUUID();
  const record: ProfileRecord = {
    id,
    name,
    executable: draft.executable?.trim() ? draft.executable.trim() : null,
    argsJson: JSON.stringify(draft.args),
    envJson: JSON.stringify(draft.env),
    cwdOverride: draft.cwdOverride?.trim() ? draft.cwdOverride.trim() : null,
    isDefault: draft.isDefault,
  };

  return { ok: true, record };
}

export function applyDefaultUniqueness(
  profiles: ProfileRecord[],
  next: ProfileRecord,
): ProfileRecord[] {
  if (!next.isDefault) {
    const others = profiles.filter((p) => p.id !== next.id);
    return [...others, next];
  }
  return [
    ...profiles
      .filter((p) => p.id !== next.id)
      .map((p) => (p.isDefault ? { ...p, isDefault: false } : p)),
    next,
  ];
}

export function resolvePaneProfile(
  profileId: string | null | undefined,
  profiles: ProfileRecord[],
): ProfileRecord | null {
  if (profileId) {
    const found = profiles.find((p) => p.id === profileId);
    if (found) return found;
  }
  return profiles.find((p) => p.isDefault) ?? null;
}

export type TerminalChoice = {
  /** Null for what opens while no profile is the default. */
  profileId: string | null;
  name: string;
  isDefault: boolean;
};

/** What a new terminal can be opened with; empty while there is no choice. */
export function newTerminalChoices(
  profiles: ProfileRecord[],
  systemShellLabel: string,
): TerminalChoice[] {
  const choices: TerminalChoice[] = profiles.map(({ id, name, isDefault }) => ({
    profileId: id,
    name,
    isDefault,
  }));
  if (!profiles.some((p) => p.isDefault)) {
    choices.unshift({ profileId: null, name: systemShellLabel, isDefault: true });
  }
  return choices.length > 1 ? choices : [];
}

export function paneProfileLabel(
  profileId: string | null | undefined,
  profiles: ProfileRecord[],
  systemShellLabel = "System shell",
): string {
  return resolvePaneProfile(profileId, profiles)?.name ?? systemShellLabel;
}
