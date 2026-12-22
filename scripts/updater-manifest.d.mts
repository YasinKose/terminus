export type UpdaterManifest = {
  version: string;
  pub_date: string;
  platforms: Record<string, { signature: string; url: string }>;
};

export function packagesFor(version: string): Record<string, string>;
export function verifyPackage(
  data: Uint8Array,
  signature: string,
  publicKey: string,
  version: string,
): void;
export function buildManifest(options: {
  tag: string;
  publicKey: string;
  readAsset: (name: string) => Buffer;
  publishedAt: string;
}): UpdaterManifest;
