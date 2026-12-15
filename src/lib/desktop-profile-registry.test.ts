/**
 * electron/profile-registry.js — the desktop multi-business foundation
 * (issue #1571 / ESH-222).
 *
 * The migration tests run real filesystem operations against a throwaway
 * directory under `os.tmpdir()` (the same convention as app-paths.test.ts and
 * local-storage.test.ts); the failure path is covered with an injected `fs`
 * whose `renameSync` refuses one specific move, because "the disk gave up
 * halfway through moving a business's database" is exactly the scenario a
 * migration must survive and exactly the one a real disk will not reproduce on
 * demand.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const registryModule = require("../../electron/profile-registry.js") as {
  REGISTRY_FORMAT: string;
  REGISTRY_SCHEMA_VERSION: number;
  MAX_PROFILES: number;
  MIGRATION_JOURNAL_FILENAME: string;
  MIGRATION_JOURNAL_FORMAT: string;
  MIGRATION_JOURNAL_VERSION: number;
  isProfileId: (value: unknown) => boolean;
  registryPath: (installRoot: string) => string;
  migrationJournalPath: (installRoot: string) => string;
  profileDataDir: (installRoot: string, profileId: string) => string;
  emptyRegistry: () => Registry;
  validateProfile: (raw: unknown) => Record<string, unknown> | null;
  validateRegistry: (raw: unknown) => Registry | null;
  readRegistry: (installRoot: string, fsImpl?: unknown) => { state: string; registry: Registry | null };
  writeRegistry: (installRoot: string, registry: Registry, fsImpl?: unknown) => Registry;
  createProfile: (input?: Record<string, unknown>, now?: Date) => Profile;
  addProfile: (registry: Registry, input: Record<string, unknown>, now?: Date) => { ok: boolean; error?: string; profile?: Profile; registry?: Registry };
  removeProfile: (registry: Registry, id: string) => { ok: boolean; removed?: Profile; registry?: Registry };
  recordProfileIdentity: (
    registry: Registry,
    id: string,
    identity: Record<string, unknown>,
  ) => {
    ok: boolean;
    changed?: boolean;
    error?: string;
    field?: string;
    profile?: Profile;
    registry?: Registry;
  };
  selectProfile: (registry: Registry, id: string, now?: Date) => { ok: boolean; registry?: Registry; profile?: Profile };
  planLegacyImport: (installRoot: string, registry: Registry, fsImpl?: unknown) => { needed: boolean; reason?: string; entries?: Array<{ key: string; name: string; source: string }> };
  importLegacyInstall: (options: Record<string, unknown>) => {
    ok: boolean;
    imported?: boolean;
    reason?: string;
    profile?: Profile;
    registry?: Registry;
    moved?: string[];
    rolledBack?: boolean;
    rollbackFailures?: unknown[];
    error?: string;
  };
  deleteProfileData: (installRoot: string, profileId: string, fsImpl?: unknown) => { ok: boolean; deleted: boolean };
  profileHasData: (installRoot: string, profileId: string, fsImpl?: unknown) => boolean;
};

interface Profile {
  id: string;
  displayName: string;
  businessName: string | null;
  businessId: string | null;
  businessSubdomain: string | null;
  cloudOrigin: string | null;
  mode: string;
  source: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface Registry {
  format: string;
  schemaVersion: number;
  lastUsedProfileId: string | null;
  profiles: Profile[];
}

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bizamiz-profiles-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A registry seeded with one valid profile, for the mutation tests. */
function seeded(count = 1): Registry {
  let registry = registryModule.emptyRegistry();
  for (let index = 0; index < count; index += 1) {
    const added = registryModule.addProfile(registry, { displayName: `کسب‌وکار ${index + 1}` });
    expect(added.ok).toBe(true);
    registry = added.registry as Registry;
  }
  return registry;
}

/** Real fs, except `renameSync` refuses the moves the predicate selects. */
function fsRefusingRenames(predicate: (src: string, dest: string) => boolean): typeof fs {
  return new Proxy(fs, {
    get(target, property, receiver) {
      if (property === "renameSync") {
        return (src: string, dest: string) => {
          if (predicate(String(src), String(dest))) throw new Error("injected_move_failure");
          return (target.renameSync as (a: string, b: string) => void)(src, dest);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as typeof fs;
}

describe("profile ids and directories", () => {
  it("accepts only a real UUID as a profile id", () => {
    expect(registryModule.isProfileId(UUID_A)).toBe(true);
    expect(registryModule.isProfileId("not-a-uuid")).toBe(false);
    expect(registryModule.isProfileId("../../Windows")).toBe(false);
    expect(registryModule.isProfileId("")).toBe(false);
  });

  it("refuses to turn a crafted id into a path", () => {
    expect(() => registryModule.profileDataDir(root, "../../Windows/System32")).toThrow(/Invalid desktop profile id/);
  });

  it("puts every profile under businesses/<uuid>", () => {
    expect(registryModule.profileDataDir(root, UUID_A)).toBe(path.join(root, "businesses", UUID_A));
  });

  it("keeps the registry beside the folders it indexes", () => {
    expect(registryModule.registryPath(root)).toBe(path.join(root, "business-profiles.json"));
  });
});

describe("registry records", () => {
  it("has no plaintext credential field, and refuses a record that carries one", () => {
    const profile = registryModule.createProfile({ displayName: "فروشگاه یک" });
    expect(registryModule.validateProfile(profile)).not.toBeNull();
    for (const forbidden of ["password", "pgPassword", "jwtSecret", "masterKey", "token", "session"]) {
      expect(registryModule.validateProfile({ ...profile, [forbidden]: "hunter2" }), forbidden).toBeNull();
    }
  });

  it("refuses unknown fields, so the schema stays closed", () => {
    const profile = registryModule.createProfile({ displayName: "فروشگاه یک" });
    expect(registryModule.validateProfile({ ...profile, extra: "value" })).toBeNull();
  });

  it("accepts only an https origin with no path, query or userinfo", () => {
    const base = registryModule.createProfile({ displayName: "فروشگاه یک" });
    expect(registryModule.validateProfile({ ...base, cloudOrigin: "https://a.example.com" })?.cloudOrigin).toBe(
      "https://a.example.com",
    );
    for (const bad of [
      "http://a.example.com",
      "https://a.example.com/path",
      "https://a.example.com/?q=1",
      "https://user:pass@a.example.com",
      "javascript:alert(1)",
    ]) {
      expect(registryModule.validateProfile({ ...base, cloudOrigin: bad }), bad).toBeNull();
    }
  });

  it("normalises a subdomain and refuses a hostname-shaped one", () => {
    const base = registryModule.createProfile({ displayName: "فروشگاه یک" });
    expect(registryModule.validateProfile({ ...base, businessSubdomain: "Cafe-One" })?.businessSubdomain).toBe(
      "cafe-one",
    );
    for (const bad of ["cafe.example.com", "-cafe", "café"]) {
      expect(registryModule.validateProfile({ ...base, businessSubdomain: bad }), bad).toBeNull();
    }
  });

  it("requires a display name", () => {
    expect(() => registryModule.createProfile({ displayName: "   " })).toThrow(/display name/);
  });
});

describe("registry persistence", () => {
  it("round-trips a registry through an atomic write", () => {
    const registry = seeded(2);
    const written = registryModule.writeRegistry(root, registry);
    const read = registryModule.readRegistry(root);
    expect(read.state).toBe("ok");
    expect(read.registry?.profiles).toHaveLength(2);
    expect(written.profiles[0].id).toBe(read.registry?.profiles[0].id);
    // Owner-readable only, like config.json and server.pid.
    expect(fs.statSync(registryModule.registryPath(root)).mode & 0o777).toBe(0o600);
  });

  it("reports a missing registry without inventing one", () => {
    const read = registryModule.readRegistry(root);
    expect(read.state).toBe("missing");
    expect(read.registry?.profiles).toEqual([]);
  });

  it("reports a corrupt registry instead of silently replacing it", () => {
    fs.writeFileSync(registryModule.registryPath(root), "{ not json");
    expect(registryModule.readRegistry(root).state).toBe("unreadable");
    expect(fs.readFileSync(registryModule.registryPath(root), "utf8")).toBe("{ not json");
  });

  it("reports a registry from a newer schema as invalid rather than guessing", () => {
    fs.writeFileSync(
      registryModule.registryPath(root),
      JSON.stringify({ ...registryModule.emptyRegistry(), schemaVersion: registryModule.REGISTRY_SCHEMA_VERSION + 1 }),
    );
    expect(registryModule.readRegistry(root).state).toBe("invalid");
  });

  it("refuses two legacy profiles, which would both claim the default session", () => {
    const first = registryModule.createProfile({ displayName: "قدیمی یک", source: "legacy" });
    const second = registryModule.createProfile({ displayName: "قدیمی دو", source: "legacy" });
    const registry = { ...registryModule.emptyRegistry(), profiles: [first, second] };
    expect(registryModule.validateRegistry(registry)).toBeNull();
  });

  it("invalidates the whole registry when one record is malformed, so no business is dropped", () => {
    const registry = seeded(1);
    const broken = {
      ...registry,
      profiles: [{ ...registry.profiles[0], id: "not-a-uuid" }],
    };
    fs.writeFileSync(registryModule.registryPath(root), JSON.stringify(broken));
    expect(registryModule.readRegistry(root).state).toBe("invalid");
  });

  it("heals a dangling last-used pointer instead of bricking startup", () => {
    const registry = { ...seeded(1), lastUsedProfileId: UUID_B };
    fs.writeFileSync(registryModule.registryPath(root), JSON.stringify(registry));
    const read = registryModule.readRegistry(root);
    expect(read.state).toBe("ok");
    expect(read.registry?.lastUsedProfileId).toBeNull();
  });

  it("refuses to write an invalid registry", () => {
    const registry = seeded(1);
    expect(() =>
      registryModule.writeRegistry(root, { ...registry, profiles: [{ ...registry.profiles[0], id: "x" }] } as Registry),
    ).toThrow(/invalid desktop business profile registry/i);
  });
});

describe("registry mutations", () => {
  it("refuses the same enrolled business twice but allows two unenrolled profiles", () => {
    let registry = registryModule.emptyRegistry();
    const first = registryModule.addProfile(registry, {
      displayName: "یک",
      businessId: UUID_A,
      cloudOrigin: "https://a.example.com",
    });
    registry = first.registry as Registry;

    expect(
      registryModule.addProfile(registry, {
        displayName: "یک (تکراری)",
        businessId: UUID_A,
        cloudOrigin: "https://a.example.com",
      }).error,
    ).toBe("duplicate_business");

    // Neither has enrolled yet, so there is no identity to compare.
    expect(registryModule.addProfile(registry, { displayName: "دو" }).ok).toBe(true);
  });

  it("keeps two different businesses with their own Cloud origin side by side", () => {
    let registry = registryModule.emptyRegistry();
    const first = registryModule.addProfile(registry, {
      displayName: "کسب‌وکار الف",
      businessId: UUID_A,
      businessSubdomain: "cafe-alef",
      cloudOrigin: "https://app.example.com",
      mode: "hybrid",
    });
    expect(first.ok).toBe(true);
    registry = first.registry as Registry;

    const second = registryModule.addProfile(registry, {
      displayName: "کسب‌وکار ب",
      businessId: UUID_B,
      businessSubdomain: "cafe-be",
      cloudOrigin: "https://app.second.example.com",
      mode: "local",
    });
    expect(second.ok).toBe(true);
    expect(second.registry?.profiles.map((profile) => profile.cloudOrigin)).toEqual([
      "https://app.example.com",
      "https://app.second.example.com",
    ]);
    expect(second.registry?.profiles.map((profile) => profile.mode)).toEqual(["hybrid", "local"]);
  });

  it("caps the number of saved profiles", () => {
    let registry = registryModule.emptyRegistry();
    for (let index = 0; index < registryModule.MAX_PROFILES; index += 1) {
      const added = registryModule.addProfile(registry, { displayName: `کسب‌وکار ${index}` });
      expect(added.ok).toBe(true);
      registry = added.registry as Registry;
    }
    expect(registryModule.addProfile(registry, { displayName: "یکی زیاد" }).error).toBe("profile_limit");
  });

  it("removes a profile from the index and clears pointers at it", () => {
    const registry = seeded(2);
    const [first, second] = registry.profiles;
    const selected = registryModule.selectProfile(registry, first.id).registry as Registry;
    const removed = registryModule.removeProfile(selected, first.id);
    expect(removed.ok).toBe(true);
    expect(removed.registry?.profiles.map((profile) => profile.id)).toEqual([second.id]);
    expect(removed.registry?.lastUsedProfileId).toBeNull();
  });
});

describe("legacy single-business install migration", () => {
  function seedLegacyInstall() {
    fs.mkdirSync(path.join(root, "Configuration"), { recursive: true });
    fs.writeFileSync(path.join(root, "Configuration", "config.json"), JSON.stringify({ instanceId: "legacy" }));
    fs.mkdirSync(path.join(root, "Data", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "Data", "pgdata", "PG_VERSION"), "16");
    fs.mkdirSync(path.join(root, "Logs"), { recursive: true });
    fs.writeFileSync(path.join(root, "Logs", "desktop.log"), "legacy log line");
  }

  it("imports the whole legacy root as the first profile", () => {
    seedLegacyInstall();
    const registry = registryModule.emptyRegistry();
    const plan = registryModule.planLegacyImport(root, registry);
    expect(plan.needed).toBe(true);
    expect(plan.entries?.map((entry) => entry.name)).toEqual(["Configuration", "Data", "Logs"]);

    const result = registryModule.importLegacyInstall({ installRoot: root, registry });
    expect(result.ok).toBe(true);
    expect(result.imported).toBe(true);
    expect(result.moved).toEqual(["Configuration", "Data", "Logs"]);

    const profileRoot = registryModule.profileDataDir(root, result.profile!.id);
    expect(fs.readFileSync(path.join(profileRoot, "Configuration", "config.json"), "utf8")).toContain("legacy");
    expect(fs.readFileSync(path.join(profileRoot, "Data", "pgdata", "PG_VERSION"), "utf8")).toBe("16");
    expect(fs.readFileSync(path.join(profileRoot, "Logs", "desktop.log"), "utf8")).toBe("legacy log line");

    // Nothing is left at the installation root, and the registry names the profile.
    expect(fs.existsSync(path.join(root, "Configuration"))).toBe(false);
    expect(fs.existsSync(path.join(root, "Data"))).toBe(false);
    expect(result.profile?.source).toBe("legacy");
    const read = registryModule.readRegistry(root);
    expect(read.state).toBe("ok");
    expect(read.registry?.profiles[0].id).toBe(result.profile!.id);
  });

  it("does nothing when there is no legacy data and no profile", () => {
    const result = registryModule.importLegacyInstall({ installRoot: root, registry: registryModule.emptyRegistry() });
    expect(result.ok).toBe(true);
    expect(result.imported).toBe(false);
    expect(result.reason).toBe("no_legacy_data");
  });

  it("does not mistake a fresh install's bootstrap folders for legacy data", () => {
    // `migrateLegacyLayout()` creates these empty folders on every install's
    // first launch, and the shell writes its own Logs/desktop.log before a
    // business is chosen. Neither is a business.
    for (const directory of ["Configuration", "Data", "Backup", "Logs"]) {
      fs.mkdirSync(path.join(root, directory), { recursive: true });
    }
    fs.writeFileSync(path.join(root, "Logs", "desktop.log"), "desktop process starting");

    const plan = registryModule.planLegacyImport(root, registryModule.emptyRegistry());
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("no_legacy_data");

    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });
    expect(result.ok).toBe(true);
    expect(result.imported).toBe(false);
    expect(result.reason).toBe("no_legacy_data");
    expect(registryModule.readRegistry(root).state).toBe("missing");
    expect(fs.existsSync(path.join(root, "businesses"))).toBe(false);
  });

  it("refuses to start an empty profile over an unfinished folder-layout migration", () => {
    // `migrateLegacyLayout()` moved some folders and failed on another (a
    // locked file), so real data is still at the flat root. Importing nothing
    // and creating an empty profile here would strand that business.
    fs.writeFileSync(path.join(root, "config.json"), JSON.stringify({ instanceId: "legacy" }));
    fs.mkdirSync(path.join(root, "Data", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "Data", "pgdata", "PG_VERSION"), "16");

    const plan = registryModule.planLegacyImport(root, registryModule.emptyRegistry());
    expect(plan.needed).toBe(false);
    expect(plan.reason).toBe("folder_layout_incomplete");

    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });
    expect(result.ok).toBe(false);
    expect(result.imported).toBe(false);
    expect(result.reason).toBe("folder_layout_incomplete");
    // Nothing moved, and no profile was created over the incomplete layout.
    expect(fs.existsSync(path.join(root, "config.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, "Data", "pgdata", "PG_VERSION"))).toBe(true);
    expect(fs.existsSync(path.join(root, "businesses"))).toBe(false);
    expect(registryModule.readRegistry(root).state).toBe("missing");
  });

  it("still imports when the layout migration left both copies, because the canonical one is authoritative", () => {
    seedLegacyInstall();
    // `migrateLegacyLayout()` wrote the marker with `skipped_target_exists`
    // for this pair; it does not mean the migration is incomplete.
    fs.writeFileSync(path.join(root, "config.json"), JSON.stringify({ instanceId: "flat-copy" }));

    const plan = registryModule.planLegacyImport(root, registryModule.emptyRegistry());
    expect(plan.needed).toBe(true);
    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });
    expect(result.ok).toBe(true);
    expect(result.imported).toBe(true);
    expect(result.profile?.source).toBe("legacy");
    // The canonical config is the one that moved; the flat duplicate is left.
    const profileRoot = registryModule.profileDataDir(root, result.profile!.id);
    expect(fs.readFileSync(path.join(profileRoot, "Configuration", "config.json"), "utf8")).toContain("legacy");
    expect(fs.existsSync(path.join(root, "config.json"))).toBe(true);
  });

  function writeJournal(profile: Profile, entries: string[], moved: string[]) {
    fs.writeFileSync(
      registryModule.migrationJournalPath(root),
      JSON.stringify({
        format: registryModule.MIGRATION_JOURNAL_FORMAT,
        version: registryModule.MIGRATION_JOURNAL_VERSION,
        profile,
        entries,
        moved,
      }),
    );
  }

  it("resumes an interrupted import into the same profile instead of orphaning moved folders", () => {
    seedLegacyInstall();
    const profile = registryModule.createProfile({
      id: UUID_A,
      displayName: "کسب‌وکار قدیمی",
      source: "legacy",
    });
    const targetRoot = registryModule.profileDataDir(root, profile.id);
    // Simulate a process killed after the first folder moved: the journal and
    // the target root exist, but the registry was never written.
    fs.mkdirSync(targetRoot, { recursive: true });
    fs.renameSync(path.join(root, "Configuration"), path.join(targetRoot, "Configuration"));
    writeJournal(profile, ["Configuration", "Data", "Logs"], ["Configuration"]);

    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });

    expect(result.ok).toBe(true);
    expect(result.imported).toBe(true);
    expect(result.profile?.id).toBe(UUID_A);
    expect(result.moved).toEqual(["Configuration", "Data", "Logs"]);
    expect(fs.readFileSync(path.join(targetRoot, "Configuration", "config.json"), "utf8")).toContain("legacy");
    expect(fs.readFileSync(path.join(targetRoot, "Data", "pgdata", "PG_VERSION"), "utf8")).toBe("16");
    expect(fs.existsSync(path.join(root, "Data"))).toBe(false);
    expect(fs.existsSync(registryModule.migrationJournalPath(root))).toBe(false);
    expect(registryModule.readRegistry(root).registry?.profiles.map((entry) => entry.id)).toEqual([UUID_A]);
  });

  it("finishes a migration killed after every folder moved but before the registry write", () => {
    seedLegacyInstall();
    const profile = registryModule.createProfile({
      id: UUID_B,
      displayName: "کسب‌وکار قدیمی",
      source: "legacy",
    });
    const targetRoot = registryModule.profileDataDir(root, profile.id);
    for (const name of ["Configuration", "Data", "Logs"]) {
      fs.mkdirSync(targetRoot, { recursive: true });
      fs.renameSync(path.join(root, name), path.join(targetRoot, name));
    }
    writeJournal(profile, ["Configuration", "Data", "Logs"], ["Configuration", "Data", "Logs"]);

    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });

    expect(result.ok).toBe(true);
    expect(result.imported).toBe(true);
    expect(result.profile?.id).toBe(UUID_B);
    expect(result.moved).toEqual(["Configuration", "Data", "Logs"]);
    expect(fs.existsSync(registryModule.migrationJournalPath(root))).toBe(false);
    expect(registryModule.readRegistry(root).state).toBe("ok");
  });

  it("resumes over the Logs folder the shell recreated after a crashed import", () => {
    seedLegacyInstall();
    const profile = registryModule.createProfile({
      id: UUID_C,
      displayName: "کسب‌وکار قدیمی",
      source: "legacy",
    });
    const targetRoot = registryModule.profileDataDir(root, profile.id);
    for (const name of ["Configuration", "Data", "Logs"]) {
      fs.mkdirSync(targetRoot, { recursive: true });
      fs.renameSync(path.join(root, name), path.join(targetRoot, name));
    }
    writeJournal(profile, ["Configuration", "Data", "Logs"], ["Configuration", "Data", "Logs"]);
    // `createLogger(installRoot)` runs before the picker on the next launch and
    // recreates Logs/desktop.log, so both the moved and the live copy exist.
    fs.mkdirSync(path.join(root, "Logs"), { recursive: true });
    fs.writeFileSync(path.join(root, "Logs", "desktop.log"), "next launch");

    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });

    expect(result.ok).toBe(true);
    expect(result.imported).toBe(true);
    expect(result.profile?.id).toBe(UUID_C);
    expect(result.moved).toEqual(["Configuration", "Data", "Logs"]);
    // The moved legacy log is kept; the live recreated one stays at the root.
    expect(fs.readFileSync(path.join(targetRoot, "Logs", "desktop.log"), "utf8")).toBe("legacy log line");
    expect(fs.readFileSync(path.join(root, "Logs", "desktop.log"), "utf8")).toBe("next launch");
    expect(fs.existsSync(registryModule.migrationJournalPath(root))).toBe(false);
  });

  it("refuses to guess when the migration journal is unreadable, leaving every folder alone", () => {
    seedLegacyInstall();
    fs.writeFileSync(registryModule.migrationJournalPath(root), "{ not a journal");

    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("migration_journal_invalid");
    expect(fs.existsSync(path.join(root, "Configuration", "config.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, "Data", "pgdata", "PG_VERSION"))).toBe(true);
    expect(fs.existsSync(path.join(root, "Logs", "desktop.log"))).toBe(true);
    expect(registryModule.readRegistry(root).state).toBe("missing");
  });

  it("never imports twice", () => {
    seedLegacyInstall();
    const first = registryModule.importLegacyInstall({ installRoot: root, registry: registryModule.emptyRegistry() });
    expect(first.ok).toBe(true);
    const second = registryModule.importLegacyInstall({ installRoot: root, registry: first.registry! });
    expect(second.ok).toBe(true);
    expect(second.imported).toBe(false);
    expect(second.reason).toBe("registry_has_profiles");
  });

  it("moves everything back when a move fails halfway, so the install still works", () => {
    seedLegacyInstall();
    const injected = fsRefusingRenames((src) => src.endsWith(`${path.sep}Data`));
    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
      fsImpl: injected,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("move_failed");
    expect(result.rolledBack).toBe(true);
    // The config that had already moved is back where the old build looks for it.
    expect(fs.existsSync(path.join(root, "Configuration", "config.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, "Data", "pgdata", "PG_VERSION"))).toBe(true);
    // No half-migrated index, no orphan profile directory, no resumable journal.
    expect(registryModule.readRegistry(root).state).toBe("missing");
    expect(fs.existsSync(registryModule.migrationJournalPath(root))).toBe(false);
    const profilesRoot = path.join(root, "businesses");
    expect(fs.existsSync(profilesRoot) ? fs.readdirSync(profilesRoot) : []).toEqual([]);
  });

  it("reports an unrecoverable rollback instead of claiming success", () => {
    seedLegacyInstall();
    // Fail the Data move, then refuse to move Configuration back too.
    const injected = fsRefusingRenames((src) => src.endsWith(`${path.sep}Data`) || src.includes(`${path.sep}businesses${path.sep}`));
    const result = registryModule.importLegacyInstall({
      installRoot: root,
      registry: registryModule.emptyRegistry(),
      fsImpl: injected,
    });
    expect(result.ok).toBe(false);
    expect(result.rolledBack).toBe(false);
    expect(result.rollbackFailures?.length).toBeGreaterThan(0);
  });
});

describe("business identity backfill (#1572)", () => {
  const identity = {
    businessId: UUID_C,
    businessSubdomain: "cafe-alefba",
    cloudOrigin: "https://app.example.com",
  };

  it("names an added profile once its enrollment proves the business", () => {
    const registry = seeded(1);
    const profileId = registry.profiles[0].id;
    // A profile created from the picker holds no identity at all.
    expect(registry.profiles[0].businessId).toBeNull();
    expect(registry.profiles[0].businessSubdomain).toBeNull();
    expect(registry.profiles[0].cloudOrigin).toBeNull();

    const result = registryModule.recordProfileIdentity(registry, profileId, identity);
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.profile).toMatchObject(identity);

    // Written through the same validating writer, so it survives a relaunch.
    registryModule.writeRegistry(root, result.registry as Registry);
    const reread = registryModule.readRegistry(root);
    expect(reread.state).toBe("ok");
    expect(reread.registry?.profiles[0]).toMatchObject(identity);
  });

  it("changes nothing when the same identity is reported again", () => {
    const registry = seeded(1);
    const profileId = registry.profiles[0].id;
    const first = registryModule.recordProfileIdentity(registry, profileId, identity);
    expect(first.ok).toBe(true);
    const again = registryModule.recordProfileIdentity(first.registry as Registry, profileId, identity);
    expect(again.ok).toBe(true);
    expect(again.changed).toBe(false);
  });

  it("never rewrites a tenant id it already holds", () => {
    const registry = seeded(1);
    const profileId = registry.profiles[0].id;
    const filled = registryModule.recordProfileIdentity(registry, profileId, identity);

    const conflict = registryModule.recordProfileIdentity(filled.registry as Registry, profileId, {
      businessId: UUID_B,
      businessSubdomain: identity.businessSubdomain,
      cloudOrigin: identity.cloudOrigin,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.error).toBe("identity_conflict");
    expect(conflict.field).toBe("businessId");
    expect(conflict.registry).toBeUndefined();
  });

  it("refuses a report carrying a credential or an unknown field", () => {
    const registry = seeded(1);
    const profileId = registry.profiles[0].id;
    expect(registryModule.recordProfileIdentity(registry, profileId, { ...identity, password: "hunter2" }).error)
      .toBe("invalid_identity");
    expect(registryModule.recordProfileIdentity(registry, profileId, { ...identity, extra: "value" }).error)
      .toBe("invalid_identity");
  });

  it("refuses shapes the registry itself would not accept", () => {
    const registry = seeded(1);
    const profileId = registry.profiles[0].id;
    for (const bad of [
      { ...identity, businessId: "not-a-uuid" },
      { ...identity, cloudOrigin: "http://app.example.com" },
      { ...identity, businessSubdomain: "not a subdomain" },
    ]) {
      expect(registryModule.recordProfileIdentity(registry, profileId, bad).error).toBe("invalid_identity");
    }
  });

  it("reports an unknown profile instead of inventing one", () => {
    expect(registryModule.recordProfileIdentity(seeded(1), UUID_B, identity).error).toBe("profile_not_found");
  });
});

describe("profile data", () => {
  it("deletes only the named profile's directory", () => {
    const registry = seeded(2);
    const [first, second] = registry.profiles;
    for (const profile of [first, second]) {
      const directory = registryModule.profileDataDir(root, profile.id);
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "marker"), profile.id);
    }

    expect(registryModule.deleteProfileData(root, first.id).deleted).toBe(true);
    expect(fs.existsSync(registryModule.profileDataDir(root, first.id))).toBe(false);
    expect(fs.existsSync(registryModule.profileDataDir(root, second.id))).toBe(true);
  });

  it("reports whether a profile holds data, which the removal confirmation needs", () => {
    const registry = seeded(1);
    const id = registry.profiles[0].id;
    expect(registryModule.profileHasData(root, id)).toBe(false);
    fs.mkdirSync(path.join(registryModule.profileDataDir(root, id), "Data", "pgdata"), { recursive: true });
    expect(registryModule.profileHasData(root, id)).toBe(true);
  });
});
