// Builds the updater's latest.json from the signed packages of a release.
// Usage: node scripts/updater-manifest.mjs <tag> <assets dir> <output file>
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REPOSITORY = "YasinKose/terminus";
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const TRUSTED_PREFIX = "trusted comment: ";

/** Updater target → package name for a version. */
export function packagesFor(version) {
  return {
    "darwin-aarch64": `Terminus_${version}_aarch64.app.tar.gz`,
    "darwin-x86_64": `Terminus_${version}_x64.app.tar.gz`,
    "linux-x86_64": `Terminus_${version}_amd64.AppImage`,
    "windows-x86_64": `Terminus_${version}_x64-setup.exe`,
  };
}

function decodeLines(value) {
  return Buffer.from(value.trim(), "base64").toString("utf8").split("\n");
}

/** Throws unless `signature` is ours, matches `data` and was made for `version`. */
export function verifyPackage(data, signature, publicKey, version) {
  const keyBytes = Buffer.from(decodeLines(publicKey)[1], "base64");
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, keyBytes.subarray(10)]),
    format: "der",
    type: "spki",
  });
  const [, signatureLine, trustedLine, globalLine] = decodeLines(signature);
  const signatureBytes = Buffer.from(signatureLine, "base64");
  if (signatureBytes.subarray(0, 2).toString() !== "ED") {
    throw new Error("unsupported signature algorithm");
  }
  if (!signatureBytes.subarray(2, 10).equals(keyBytes.subarray(2, 10))) {
    throw new Error("signed with a different key");
  }
  const body = signatureBytes.subarray(10);
  const digest = createHash("blake2b512").update(data).digest();
  if (!verify(null, digest, key, body)) {
    throw new Error("signature does not match the package");
  }
  const trusted = trustedLine.slice(TRUSTED_PREFIX.length);
  const signedComment = Buffer.concat([body, Buffer.from(trusted)]);
  if (!verify(null, signedComment, key, Buffer.from(globalLine, "base64"))) {
    throw new Error("signature comment was changed");
  }
  if (!trusted.split("\t").includes(`version:${version}`)) {
    throw new Error(`not signed for version ${version}`);
  }
}

export function buildManifest({ tag, publicKey, readAsset, publishedAt }) {
  const version = tag.replace(/^v/, "");
  const platforms = {};
  for (const [target, name] of Object.entries(packagesFor(version))) {
    const signature = readAsset(`${name}.sig`).toString("utf8").trim();
    try {
      verifyPackage(readAsset(name), signature, publicKey, version);
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    }
    platforms[target] = {
      signature,
      url: `https://github.com/${REPOSITORY}/releases/download/${tag}/${name}`,
    };
  }
  return { version, pub_date: publishedAt, platforms };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [tag, assets, output] = process.argv.slice(2);
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const manifest = buildManifest({
    tag,
    publicKey: config.plugins.updater.pubkey,
    readAsset: (name) => readFileSync(join(assets, name)),
    publishedAt: new Date().toISOString(),
  });
  writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${output}: ${Object.keys(manifest.platforms).join(", ")}`);
}
