/**
 * Drift guard for the configuration/branding hygiene decisions in issue #1004.
 *
 * The root package metadata, the local compose file and the env template are
 * easy to regress during copy-paste. These assertions keep the whole-suite
 * description, the real repository URLs, the explicit local database password
 * and the digest-pinned LiteLLM image in place.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf8")) as T;
}

describe("configuration hygiene (#1004)", () => {
  it("describes the whole platform and points at the real repository", () => {
    const pkg = readJson<{
      name: string;
      description: string;
      repository: { url: string };
      bugs: { url: string };
      homepage: string;
    }>("package.json");

    expect(pkg.description).toMatch(/multi-app business platform/i);
    expect(pkg.description).not.toMatch(/point-of-sale system for cafes and restaurants/i);
    expect(pkg.repository.url).toBe("git+https://github.com/hamidnoshady/biza-miz.git");
    expect(pkg.bugs.url).toBe("https://github.com/hamidnoshady/biza-miz/issues");
    expect(pkg.homepage).toBe("https://github.com/hamidnoshady/biza-miz#readme");

    // The npm package name is intentionally retained for backup/restore and
    // LiteLLM metadata compatibility; the lockfile must agree with it.
    const lock = readJson<{ name: string; packages: { "": { name: string } } }>("package-lock.json");
    expect(lock.name).toBe(pkg.name);
    expect(lock.packages[""].name).toBe(pkg.name);
  });

  it("requires an explicit compose database password and pins LiteLLM", () => {
    const compose = readFileSync(path.join(root, "docker-compose.yml"), "utf8");

    expect(compose).toContain("${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}");
    expect(compose).not.toMatch(/POSTGRES_PASSWORD:\s*pos\b/);
    expect(compose).not.toMatch(/POSTGRES_PASSWORD:-\s*pos\b/);
    expect(compose).toMatch(/image:\s*ghcr\.io\/berriai\/litellm@sha256:[a-f0-9]{64}/);
    expect(compose).not.toMatch(/ghcr\.io\/berriai\/litellm:main-stable/);
  });
});
