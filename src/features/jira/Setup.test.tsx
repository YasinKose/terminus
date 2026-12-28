import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSnippetStore } from "@/features/snippets/snippetStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import i18n from "@/i18n";
import { copyText } from "@/lib/tauri/clipboard";
import { openWebUrl } from "@/lib/tauri/links";
import * as detection from "@/platform/detection";
import { jiraError } from "@/test/jiraApi";
import { resetJiraStoreForTests, useJiraStore } from "./jiraStore";
import { Reconnect, Setup } from "./Setup";

vi.mock("@/lib/tauri/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("@/lib/tauri/links", () => ({ openWebUrl: vi.fn() }));

const INSTALL = [
  "brew trust --formula atlassian/acli/acli",
  "brew tap atlassian/homebrew-acli",
  "brew install acli",
].join("\n");
const LOGIN = "acli jira auth login --web";

const runInNewTerminal = vi.fn(async () => undefined);

function show(code: string | null, platform: detection.DesktopPlatform = "macos") {
  vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
  useJiraStore.setState({ error: code ? jiraError(code) : null });
  return render(<Setup />);
}
const button = (name: string) => screen.getByRole("button", { name });
const currentStep = () =>
  screen
    .getAllByRole("listitem")
    .find((item) => item.getAttribute("aria-current") === "step");

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  vi.mocked(openWebUrl).mockReset();
  runInNewTerminal.mockReset().mockResolvedValue(undefined);
  resetJiraStoreForTests();
  useSnippetStore.setState({ runInNewTerminal });
  useWorkspaceStore.setState({ activeWorkspaceId: "w1" });
});

describe("Setup", () => {
  it("setup runs only visible fixed commands", async () => {
    const { container } = show("JIRA_AUTH");
    expect(currentStep()).toHaveTextContent("Log in with your browser");
    expect(screen.getByText(LOGIN)).toBeVisible();
    expect(container.querySelectorAll("code")).toHaveLength(1);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(runInNewTerminal).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(button("Log in")));

    expect(runInNewTerminal).toHaveBeenCalledTimes(1);
    expect(runInNewTerminal).toHaveBeenCalledWith("w1", LOGIN);
  });

  it.each(["w1", null])(
    "only shows and copies what installs the tool, in workspace %s",
    async (activeWorkspaceId) => {
      useWorkspaceStore.setState({ activeWorkspaceId });
      const { container } = show("JIRA_MISSING");
      expect(currentStep()).toHaveTextContent("Install the tool");
      expect(container.querySelector("code")?.textContent).toBe(INSTALL);

      await act(async () => fireEvent.click(button("Copy commands")));

      expect(copyText).toHaveBeenCalledExactlyOnceWith(INSTALL);
      expect(button("Copied")).toBeVisible();
      // For who has no Homebrew.
      fireEvent.click(button("Open the installation page"));
      expect(openWebUrl).toHaveBeenCalledExactlyOnceWith(
        "https://developer.atlassian.com/cloud/acli/guides/how-to-get-started/",
      );
      expect(runInNewTerminal).not.toHaveBeenCalled();
    },
  );

  it("offers the same where something is still shown", async () => {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
    const { container } = render(<Reconnect step="install" />);
    expect(container.querySelector("code")?.textContent).toBe(INSTALL);
    await act(async () => fireEvent.click(button("Copy commands")));
    expect(copyText).toHaveBeenCalledExactlyOnceWith(INSTALL);
    expect(runInNewTerminal).not.toHaveBeenCalled();
  });

  it("opens one terminal, however often the button is pressed", async () => {
    runInNewTerminal.mockReturnValue(new Promise(() => undefined));
    show("JIRA_AUTH");

    fireEvent.click(button("Log in"));
    fireEvent.click(button("Log in"));

    expect(runInNewTerminal).toHaveBeenCalledTimes(1);
    // Enter that is still held down would go on in the new terminal.
    const isLetThrough = fireEvent.keyDown(document.body, {
      key: "Enter",
      code: "Enter",
      repeat: true,
    });
    expect(isLetThrough).toBe(false);
  });

  it("without a workspace gives the command", async () => {
    useWorkspaceStore.setState({ activeWorkspaceId: null });
    show("JIRA_AUTH");
    expect(screen.getByText(LOGIN)).toBeVisible();

    await act(async () => fireEvent.click(button("Copy command")));

    expect(copyText).toHaveBeenCalledWith(LOGIN);
    expect(runInNewTerminal).not.toHaveBeenCalled();
    expect(button("Copied")).toBeVisible();
  });

  it("says that it looks again, and opens no second terminal", () => {
    show("JIRA_AUTH");
    expect(screen.queryByText("Connecting to Jira…")).toBeNull();

    act(() => useJiraStore.setState({ pending: { check: 1 } }));

    expect(currentStep()).toHaveTextContent("Connecting to Jira…");
    expect(button("Log in")).toBeDisabled();
    fireEvent.click(button("Log in"));
    expect(runInNewTerminal).not.toHaveBeenCalled();
  });

  it.each(["macos", "windows"] as const)(
    "says that it looks again also where it runs nothing: %s",
    (platform) => {
      show("JIRA_MISSING", platform);
      act(() => useJiraStore.setState({ pending: { check: 1 } }));
      expect(currentStep()).toHaveTextContent("Connecting to Jira…");
      expect(button("Open the installation page")).toBeEnabled();
    },
  );

  it("does not claim to have copied what was not", async () => {
    useWorkspaceStore.setState({ activeWorkspaceId: null });
    vi.mocked(copyText).mockResolvedValue(false);
    show("JIRA_AUTH");
    await act(async () => fireEvent.click(button("Copy command")));
    expect(button("Copy command")).toBeVisible();
  });

  it.each(["windows", "linux", "unknown"] as const)(
    "on %s opens the page of Atlassian, and logs in the same way",
    async (platform) => {
      useWorkspaceStore.setState({ activeWorkspaceId: null });
      const { container, unmount } = show("JIRA_MISSING", platform);
      expect(container.querySelector("code")).toBeNull();
      fireEvent.click(button("Open the installation page"));
      expect(openWebUrl).toHaveBeenCalledWith(
        "https://developer.atlassian.com/cloud/acli/guides/how-to-get-started/",
      );
      unmount();

      useWorkspaceStore.setState({ activeWorkspaceId: "w1" });
      show("JIRA_AUTH", platform);
      await act(async () => fireEvent.click(button("Log in")));
      expect(runInNewTerminal).toHaveBeenCalledWith("w1", LOGIN);
    },
  );

  it("does not blame the setup when Jira cannot be reached", () => {
    const refresh = vi.fn(async () => undefined);
    useJiraStore.setState({ refresh });
    show("JIRA_NETWORK");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Jira could not be reached.",
    );

    fireEvent.click(button("Retry"));

    expect(refresh).toHaveBeenCalledWith(true);
  });

  it("says one thing at a time while it tries again", () => {
    show("JIRA_NETWORK");
    act(() => useJiraStore.setState({ pending: { check: 1 } }));
    expect(screen.getByRole("status")).toHaveTextContent("Connecting to Jira…");
    expect(screen.queryByText("Jira could not be read")).toBeNull();
    expect(button("Retry")).toBeDisabled();
  });

  it("shows what the tool said when only that is known", () => {
    show("JIRA_RESPONSE");
    expect(screen.getByRole("status")).toHaveTextContent(
      "acli said JIRA_RESPONSE",
    );
  });

  it("says that it is connecting before anything is known", () => {
    useJiraStore.setState({ pending: { check: 1 } });
    show(null);
    expect(screen.getByRole("status")).toHaveTextContent("Connecting to Jira…");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("speaks Turkish", async () => {
    await act(() => i18n.changeLanguage("tr"));
    show("JIRA_AUTH");
    expect(currentStep()).toHaveTextContent("Tarayıcıda giriş yapın");
    expect(button("Giriş yap")).toBeVisible();
  });
});
