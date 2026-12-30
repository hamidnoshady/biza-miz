import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { canonicalDesktopManifestPayload, type DesktopReleaseManifest } from "../../src/lib/desktop-release";

/** A throwaway signing identity shared by the validator and isolated DB route tests. */
export function certificateFreeRegistration(version = "2.0.0") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyId = `sha256:${createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex")}`;
  const entry = { id: keyId, algorithm: "ed25519", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) };
  const manifest: DesktopReleaseManifest = {
    schemaVersion: 2, appId: "bizamiz-desktop", signatureAlgorithm: "ed25519", signingKeyId: keyId,
    version, releaseSequence: 2000000, buildCommit: "a".repeat(40), buildId: "fixture",
    channel: "stable", platform: "win32", architecture: "x64", releasedAt: "2026-11-27T10:43:36.803Z",
    expiresAt: null, minimumSupportedVersion: "1.0.218", mandatory: false, manifestSignature: "",
    installer: { url: "https://example.test/installer.exe", sha256: "b".repeat(64), size: 1024,
      signatureRequired: false, expectedPublisher: null, expectedPublisherThumbprint: null },
    database: { migrationVersion: 311, minimumSchemaVersion: 1, maximumSchemaVersion: 311, backupRequired: true },
    releaseNotes: ["Synthetic release"], recovery: { knownGoodVersion: null, notes: null },
  };
  const { installer, database, recovery, ...release } = manifest;
  const body = {
    ...release, status: "published", rolloutState: "internal", rolloutPercentage: 0,
    manifestSignature: sign(null, Buffer.from(canonicalDesktopManifestPayload(manifest)), privateKey).toString("base64"),
    installerUrl: installer.url, installerSha256: installer.sha256, installerSize: installer.size,
    signatureRequired: installer.signatureRequired, migrationVersion: database.migrationVersion,
    minimumSchemaVersion: database.minimumSchemaVersion, maximumSchemaVersion: database.maximumSchemaVersion,
    recoveryNotes: recovery.notes,
  };
  return { body, entry };
}
