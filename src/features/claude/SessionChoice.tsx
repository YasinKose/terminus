import { LoaderCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { reportError } from "@/lib/errors";
import type { ClaudeSession } from "@/lib/tauri/claude";
import {
  closeClaudeImport,
  importClaudeSessions,
  preselected,
  useClaudeImport,
} from "./claudeImport";
import { SessionSearchField } from "./SessionSearchField";
import { useSessionSearch } from "./sessionSearch";

const selectable = ({ running, movable }: ClaudeSession) => !running || movable;

export function SessionChoice({
  projectId,
  root,
  sessions,
}: {
  projectId: string;
  root: string;
  sessions: ClaudeSession[];
}) {
  const { t } = useTranslation();
  const search = useSessionSearch(projectId, root, sessions);
  /** Chosen for the user, until they look for others. */
  const [recent, setRecent] = useState(() => preselected(sessions, Date.now()));
  /** What the user chose or took out. */
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  /** What the user is asked about: these are open in another terminal. */
  const [asking, setAsking] = useState<ClaudeSession[] | null>(null);
  const saving = useClaudeImport((s) => s.saving);
  // Whoever looks for one session does not expect to get the recent ones too.
  const isChosen = (id: string) =>
    picked.get(id) ?? (!search.filtering && recent.includes(id));
  const toBring = sessions.filter(({ id }) => isChosen(id));

  if (sessions.length === 0) {
    return (
      <>
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("claude.import.empty")}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeClaudeImport}>
            {t("common.actions.close")}
          </Button>
        </DialogFooter>
      </>
    );
  }

  const bringIn = async (chosen: ClaudeSession[]) => {
    try {
      const { added, kept } = await importClaudeSessions(projectId, chosen);
      if (added > 0) toast.success(t("claude.import.done", { count: added }));
      if (kept.length > 0) {
        toast.warning(t("claude.import.kept", { count: kept.length }), {
          description: kept
            .map(({ title }) => title ?? t("claude.untitled"))
            .join(", "),
        });
      }
      closeClaudeImport();
    } catch (error) {
      reportError(t("claude.import.failed"), error);
    }
  };

  if (asking) {
    const openElsewhere = asking.filter(({ running }) => running);
    return (
      <div className="space-y-4">
        <div role="alert">
          <p className="text-sm font-medium">
            {t("claude.import.move.title", { count: openElsewhere.length })}
          </p>
          <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-muted-foreground">
            {openElsewhere.map(({ id, title }) => (
              <li key={id} className="break-words">
                {title ?? t("claude.untitled")}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-muted-foreground">
            {t("claude.import.move.description")}
          </p>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            autoFocus
            disabled={saving}
            onClick={() => setAsking(null)}
          >
            {t("claude.import.move.back")}
          </Button>
          <Button type="button" disabled={saving} onClick={() => void bringIn(asking)}>
            {saving ? (
              <LoaderCircle
                aria-hidden
                className="animate-spin motion-reduce:animate-none"
              />
            ) : null}
            {t("claude.import.move.confirm")}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  const visible = search.shown.map(({ session }) => session).filter(selectable);
  const all = visible.length > 0 && visible.every(({ id }) => isChosen(id));
  const toggle = (ids: string[], on: boolean) => {
    setPicked(new Map([...picked, ...ids.map((id) => [id, on] as const)]));
    if (search.filtering) setRecent([]);
  };

  return (
    <div className="space-y-4">
      <SessionSearchField search={search} />
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          // An answer that comes now would change what is chosen.
          search.cancel();
          if (toBring.some(({ running }) => running)) setAsking(toBring);
          else void bringIn(toBring);
        }}
      >
        <div>
          <label className="flex h-8 items-center gap-2.5 px-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={all}
              disabled={visible.length === 0}
              onChange={() =>
                toggle(
                  visible.map(({ id }) => id),
                  !all,
                )
              }
            />
            {t("claude.import.selectAll")}
          </label>
          <ul className="max-h-80 overflow-y-auto overscroll-contain rounded-lg border border-border p-1">
            {search.shown.length === 0 ? (
              <li className="px-2 py-6 text-center text-sm text-muted-foreground">
                {t("claude.search.nothing")}
              </li>
            ) : null}
            {search.shown.map(({ session, why }) => (
              <SessionRow
                key={session.id}
                session={session}
                why={why}
                root={root}
                chosen={isChosen(session.id)}
                onChange={(on) => toggle([session.id], on)}
              />
            ))}
          </ul>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={closeClaudeImport}
          >
            {t("claude.import.skip")}
          </Button>
          <Button type="submit" disabled={toBring.length === 0 || saving}>
            {t("claude.import.submit", { count: toBring.length })}
          </Button>
        </DialogFooter>
      </form>
    </div>
  );
}

function SessionRow({
  session,
  why,
  root,
  chosen,
  onChange,
}: {
  session: ClaudeSession;
  why: string | null;
  root: string;
  chosen: boolean;
  onChange: (chosen: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [i18n.language],
  );
  const { title, cwd, branch, updatedAt, running, movable } = session;
  const when = !running
    ? date.format(updatedAt)
    : t(movable ? "claude.import.running" : "claude.import.unmovable");

  return (
    <li className="[contain-intrinsic-size:auto_2.75rem] [content-visibility:auto]">
      <label className="flex items-start gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-accent/60 has-disabled:opacity-60 has-disabled:hover:bg-transparent">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-primary"
          checked={chosen}
          disabled={!selectable(session)}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">
            {title ?? t("claude.untitled")}
          </span>
          <span className="block truncate text-xs text-muted-foreground tabular-nums">
            {[when, cwd.slice(root.length).replace(/^[/\\]/, ""), branch]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {why ? (
            <span className="mt-0.5 block text-xs break-words text-foreground/80">
              {why}
            </span>
          ) : null}
        </span>
      </label>
    </li>
  );
}
