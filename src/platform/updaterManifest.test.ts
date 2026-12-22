import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildManifest, packagesFor } from "../../scripts/updater-manifest.mjs";

const KEY_ID = Buffer.from("12345678");

function createKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const line = Buffer.concat([Buffer.from("Ed"), KEY_ID, raw]);
  const text = `untrusted comment: key\n${line.toString("base64")}\n`;
  return { privateKey, publicKey: Buffer.from(text).toString("base64") };
}

function signPackage(data: Buffer, key: KeyObject, version: string): Buffer {
  const digest = createHash("blake2b512").update(data).digest();
  const body = sign(null, digest, key);
  const comment = `timestamp:1\tfile:x\tversion:${version}`;
  const global = sign(null, Buffer.concat([body, Buffer.from(comment)]), key);
  const line = Buffer.concat([Buffer.from("ED"), KEY_ID, body]);
  return Buffer.from(
    Buffer.from(
      `untrusted comment: s\n${line.toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`,
    ).toString("base64"),
  );
}

function release(signedVersion = "1.2.3") {
  const { privateKey, publicKey } = createKey();
  const assets = new Map<string, Buffer>();
  for (const name of Object.values(packagesFor("1.2.3"))) {
    const data = Buffer.from(`package ${name}`);
    assets.set(name, data);
    assets.set(`${name}.sig`, signPackage(data, privateKey, signedVersion));
  }
  const build = (key = publicKey) =>
    buildManifest({
      tag: "v1.2.3",
      publicKey: key,
      publishedAt: "2026-01-01T00:00:00.000Z",
      readAsset: (name) => {
        const asset = assets.get(name);
        if (!asset) throw new Error(`missing ${name}`);
        return asset;
      },
    });
  return { assets, build };
}

describe("updater manifest", () => {
  it("lists every supported platform", () => {
    const manifest = release().build();
    expect(manifest.version).toBe("1.2.3");
    expect(Object.keys(manifest.platforms).sort()).toEqual([
      "darwin-aarch64",
      "darwin-x86_64",
      "linux-x86_64",
      "windows-x86_64",
    ]);
    expect(manifest.platforms["darwin-aarch64"]?.url).toBe(
      "https://github.com/YasinKose/terminus/releases/download/v1.2.3/Terminus_1.2.3_aarch64.app.tar.gz",
    );
  });

  it("rejects changed packages, other keys and other versions", () => {
    const changed = release();
    changed.assets.set(
      "Terminus_1.2.3_x64-setup.exe",
      Buffer.from("something else"),
    );
    expect(() => changed.build()).toThrow(/does not match/);
    expect(() => release().build(createKey().publicKey)).toThrow();
    expect(() => release("1.2.2").build()).toThrow(/not signed for version/);
  });

  it("fails when a platform is missing", () => {
    const incomplete = release();
    incomplete.assets.delete("Terminus_1.2.3_amd64.AppImage.sig");
    expect(() => incomplete.build()).toThrow(/missing/);
  });
});
