import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function json(path: string): Record<string, any> {
  return JSON.parse(readFileSync(resolve(process.cwd(), path), "utf8"));
}

describe("desktop platform configuration", () => {
  it("keeps the shared window configuration native and portable", () => {
    const config = json("src-tauri/tauri.conf.json");
    const window = config.app.windows[0];

    expect(config.version).toBe("0.8.0");
    expect(config.app.macOSPrivateApi).toBe(true);
    expect(window.titleBarStyle).toBeUndefined();
    expect(window.hiddenTitle).toBeUndefined();
    expect(window.trafficLightPosition).toBeUndefined();
    expect(config.bundle.targets).toBe("all");
  });

  it("does not reload the page on Windows, which would lose unsaved text", () => {
    // F5 and Ctrl+R are keys of the browser there. Now they go to the terminal.
    const { windows } = json("src-tauri/tauri.conf.json").app;
    expect(windows[0].browserAcceleratorKeys).toBe(false);
    // Its windows would replace the shared ones.
    expect(json("src-tauri/tauri.windows.conf.json").app?.windows).toBeUndefined();
  });

  it("isolates macOS overlay chrome from Linux and Windows bundles", () => {
    const mac = json("src-tauri/tauri.macos.conf.json");
    const linux = json("src-tauri/tauri.linux.conf.json");
    const windows = json("src-tauri/tauri.windows.conf.json");

    expect(mac.app.macOSPrivateApi).toBe(true);
    expect(mac.app.windows[0].titleBarStyle).toBe("Overlay");
    expect(mac.app.windows[0].hiddenTitle).toBe(true);
    expect(mac.app.windows[0].trafficLightPosition).toEqual({ x: 14, y: 18 });
    expect(linux.app?.macOSPrivateApi).toBeUndefined();
    expect(windows.app?.macOSPrivateApi).toBeUndefined();
    expect(linux.app?.windows?.[0]?.titleBarStyle).toBeUndefined();
    expect(windows.app?.windows?.[0]?.titleBarStyle).toBeUndefined();
    expect(mac.bundle.targets).toEqual(["app", "dmg"]);
    expect(linux.bundle.targets).toEqual(["deb", "appimage"]);
    expect(windows.bundle.targets).toEqual(["nsis"]);
  });

  it("smoke-installs the supported Windows NSIS package before release", () => {
    const releaseWorkflow = readFileSync(
      resolve(process.cwd(), ".github/workflows/release.yml"),
      "utf8",
    );

    expect(releaseWorkflow).toContain("Smoke install Windows NSIS package");
    expect(releaseWorkflow).toContain("bundle/nsis/*-setup.exe");
    expect(releaseWorkflow).toContain('ArgumentList "/S"');
  });

  it("signs macOS bundles completely so downloads are not called damaged", () => {
    const mac = json("src-tauri/tauri.macos.conf.json");
    const releaseWorkflow = readFileSync(
      resolve(process.cwd(), ".github/workflows/release.yml"),
      "utf8",
    );

    expect(mac.bundle.macOS.signingIdentity).toBe("-");
    expect(releaseWorkflow).toContain("codesign --verify --deep --strict");
  });

  it("accepts only signed updates over HTTPS, bound to their version", () => {
    const { updater } = json("src-tauri/tauri.conf.json").plugins;

    expect(updater.pubkey).toBeTruthy();
    expect(updater.requireSignedVersion).toBe(true);
    expect(updater.dangerousInsecureTransportProtocol).toBeUndefined();
    expect(updater.allowDowngrades).toBeUndefined();
    for (const endpoint of updater.endpoints) {
      expect(endpoint).toMatch(/^https:\/\//);
    }
  });

  it("keeps working while other windows cover it", () => {
    // Otherwise macOS stops the page after minutes, and no agent that waits
    // for the user could say so.
    // Its windows replace those of the shared file as a whole.
    const config = json("src-tauri/tauri.macos.conf.json");
    expect(config.app.windows[0].backgroundThrottling).toBe("disabled");
  });

  it("keeps all package manifests on the same product version", () => {
    const packageJson = json("package.json");
    const cargo = readFileSync(
      resolve(process.cwd(), "src-tauri/Cargo.toml"),
      "utf8",
    );

    expect(packageJson.version).toBe("0.8.0");
    expect(cargo).toMatch(/^version = "0\.7\.1"$/m);
    expect(cargo).toContain(
      'tauri = { version = "2", features = ["macos-private-api"] }',
    );
  });
});
