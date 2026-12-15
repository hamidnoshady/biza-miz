import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertSecurePosture } from "./deployment-posture";

const require = createRequire(import.meta.url);
const { compactJson, compactRuntimeJson } = require("../../scripts/desktop/compact-runtime-json.cjs") as {
  compactJson: (source: string) => string;
  compactRuntimeJson: (runtimeDirectory: string) => Promise<{ files: number; bytesSaved: number }>;
};
const { stripNextTraceMetadata } = require("../../scripts/desktop/strip-next-trace-metadata.cjs") as {
  stripNextTraceMetadata: (runtimeDirectory: string) => Promise<number>;
};
const { desktopServerEnvironment, postgresStartStrategy, pgCtlStartArguments } = require(
  "../../electron/backend-manager.js",
) as {
  desktopServerEnvironment: (
    config: { jwtSecret: string; appPort: number; instanceId: string },
    runtimeUrl: string,
    superuserUrl: string,
  ) => Record<string, string>;
  postgresStartStrategy: (platform?: string) => "pg_ctl" | "embedded";
  pgCtlStartArguments: (dataDir: string, logPath: string, port: number) => string[];
};
const writeSigningStatus = require("../../electron/scripts/write-signing-status.js") as (result: {
  outDir: string;
  artifactPaths: string[];
}) => Promise<void>;
const windowsSigningConfig = require("../../electron/scripts/windows-signing-config.js") as {
  afterAllArtifactBuild?: string;
  artifactBuildCompleted?: string;
};

describe("packaged desktop production posture", () => {
  it("pins a supported Node.js 24 Electron runtime and build target", () => {
    const rootManifest = JSON.parse(readFileSync(path.resolve("package.json"), "utf8"));
    const desktopManifest = JSON.parse(readFileSync(path.resolve("electron/package.json"), "utf8"));
    const desktopLock = JSON.parse(readFileSync(path.resolve("electron/package-lock.json"), "utf8"));
    const runtimeBuilder = readFileSync(path.resolve("scripts/build-desktop-runtime.mjs"), "utf8");
    const electronVersion = desktopManifest.devDependencies.electron as string;

    expect(rootManifest.engines.node).toBe(">=24");
    expect(desktopManifest.engines.node).toBe(">=24");
    expect(desktopManifest.build.electronLanguages).toEqual(["en-US", "fa"]);
    expect(electronVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Number.parseInt(electronVersion.split(".")[0], 10)).toBeGreaterThanOrEqual(44);
    expect(desktopLock.packages["node_modules/electron"].version).toBe(electronVersion);
    expect(desktopManifest.build.extraResources).toContainEqual({
      from: "../.desktop-runtime/node_modules",
      to: "desktop-runtime/node_modules",
      filter: ["**/*"],
    });
    expect(runtimeBuilder).toContain('target: "node24"');
    expect(runtimeBuilder).toContain('engines: { node: ">=24" }');
  });

  it("compacts JSON whitespace without changing strings, escapes or numeric literals", () => {
    const source = String.raw`{
      "label": "تهران café with spaces and \\\"quotes\\\" and \\ slash",
      "escaped": "\u0020\n\t",
      "bigint": 9007199254740993,
      "decimal": -0.0000000000001234567890123456789e+123,
      "array": [ true, false, null, { "nested": "value with spaces" } ]
    }`;
    const compact = compactJson(source);
    expect(JSON.parse(compact)).toEqual(JSON.parse(source));
    expect(compact).toContain('"bigint":9007199254740993');
    expect(compact).toContain('"decimal":-0.0000000000001234567890123456789e+123');
    expect(compact).toContain(String.raw`"escaped":"\u0020\n\t"`);
    expect(compactJson(compact)).toBe(compact);
    expect(() => compactJson('{ "broken": }')).toThrow();
  });

  it("compacts only the allowlisted staged font table, preserving every metric and other files", async () => {
    const runtime = mkdtempSync(path.join(os.tmpdir(), "desktop-json-assets-"));
    const relative = "node_modules/next/dist/server/capsize-font-metrics.json";
    const staged = path.join(runtime, relative);
    const original = readFileSync(path.resolve(relative), "utf8");
    const unrelated = '{ "signed": "keep these exact bytes" }\n';
    try {
      // A trace that no longer includes the optional font table is supported.
      expect(await compactRuntimeJson(runtime)).toEqual({ files: 0, bytesSaved: 0 });
      mkdirSync(path.dirname(staged), { recursive: true });
      writeFileSync(staged, original);
      writeFileSync(path.join(runtime, "provenance.json"), unrelated);
      writeFileSync(path.join(runtime, "route.js"), "/* executable code is unchanged */\n");
      const result = await compactRuntimeJson(runtime);
      const compact = readFileSync(staged, "utf8");
      expect(result.files).toBe(1);
      expect(result.bytesSaved).toBe(Buffer.byteLength(original) - Buffer.byteLength(compact));
      // The pinned Next 15 font table saves 1,720,200 bytes, covering the
      // 1,552,771-byte overage without raising the Windows 644 MiB gate.
      expect(result.bytesSaved).toBeGreaterThan(1_600_000);
      expect(JSON.parse(compact)).toEqual(JSON.parse(original));
      expect(require(staged)).toEqual(JSON.parse(original));
      expect(readFileSync(path.join(runtime, "provenance.json"), "utf8")).toBe(unrelated);
      expect(readFileSync(path.join(runtime, "route.js"), "utf8")).toBe("/* executable code is unchanged */\n");
      expect(readFileSync(path.resolve(relative), "utf8")).toBe(original);
      expect(await compactRuntimeJson(runtime)).toEqual({ files: 0, bytesSaved: 0 });
      writeFileSync(staged, "invalid JSON");
      await expect(compactRuntimeJson(runtime)).rejects.toThrow();
      const builder = readFileSync(path.resolve("scripts/build-desktop-runtime.mjs"), "utf8");
      expect(builder.indexOf("await compactRuntimeJson(outDir)")).toBeGreaterThan(builder.indexOf("await stageExternalNextEntrypoints(serverBundlePath)"));
    } finally {
      rmSync(runtime, { recursive: true, force: true });
    }
  });

  it("strips only build-time Next trace manifests from the staged runtime", async () => {
    const runtime = mkdtempSync(path.join(os.tmpdir(), "desktop-trace-metadata-"));
    const nextServer = path.join(runtime, ".next", "server", "app", "api", "example");
    const productionDependency = path.join(runtime, "node_modules", "sample-package");

    try {
      mkdirSync(nextServer, { recursive: true });
      mkdirSync(productionDependency, { recursive: true });
      writeFileSync(path.join(nextServer, "route.js.nft.json"), "build-time trace");
      writeFileSync(path.join(runtime, "server.js.nft.json"), "standalone trace");
      writeFileSync(path.join(runtime, ".next", "server", "required-server-files.json"), "runtime manifest");
      writeFileSync(path.join(nextServer, "route.js"), "runtime route");
      writeFileSync(path.join(productionDependency, "package.nft.json"), "dependency metadata");

      expect(await stripNextTraceMetadata(runtime)).toBe(2);
      expect(existsSync(path.join(nextServer, "route.js.nft.json"))).toBe(false);
      expect(existsSync(path.join(runtime, "server.js.nft.json"))).toBe(false);
      expect(existsSync(path.join(runtime, ".next", "server", "required-server-files.json"))).toBe(true);
      expect(existsSync(path.join(nextServer, "route.js"))).toBe(true);
      expect(existsSync(path.join(productionDependency, "package.nft.json"))).toBe(true);
    } finally {
      rmSync(runtime, { recursive: true, force: true });
    }
  });

  it("keeps component-generation tooling out of the production dependency graph", () => {
    const rootManifest = JSON.parse(readFileSync(path.resolve("package.json"), "utf8"));
    const rootLock = JSON.parse(readFileSync(path.resolve("package-lock.json"), "utf8"));

    // The shadcn CLI generates source and supplies a build-time CSS import;
    // neither the application server nor the packaged desktop runs it. Keeping
    // it in dependencies also misclassifies its glob/code-generation tooling
    // as shipped code and fails both production dependency audit gates.
    expect(rootManifest.dependencies).not.toHaveProperty("shadcn");
    expect(rootManifest.devDependencies.shadcn).toBeTruthy();
    expect(rootLock.packages[""].dependencies).not.toHaveProperty("shadcn");
    expect(rootLock.packages[""].devDependencies.shadcn).toBe(rootManifest.devDependencies.shadcn);
    for (const name of ["shadcn", "ts-morph", "@ts-morph/common", "fast-glob", "micromatch", "braces"]) {
      expect(rootLock.packages[`node_modules/${name}`], `${name} must remain development-only`).toMatchObject({
        dev: true,
      });
    }
  });

  it("checks stable tag collisions only for releases, not unique CI previews", () => {
    const workflow = readFileSync(path.resolve(".github/workflows/build-desktop-installer.yml"), "utf8");
    expect(workflow).toContain('if ($env:RELEASE_BUILD -eq "true" -and (git tag --list "desktop-v$next")) {');
    expect(workflow).not.toContain('if (git tag --list "desktop-v$next") {');
    expect(workflow).toContain('$version = if ($env:RELEASE_BUILD -eq "true") { $next } else { "$next-ci.$env:GITHUB_RUN_NUMBER" }');
  });

  it("always launches the internal server as a loopback-only production site", () => {
    const env = desktopServerEnvironment(
      { jwtSecret: "test", appPort: 3042, instanceId: "instance" },
      "postgres://pos_app:test@127.0.0.1:5544/pos",
      "postgres://postgres:test@127.0.0.1:5544/pos",
    );
    expect(env).toMatchObject({
      NODE_ENV: "production",
      DEPLOYMENT_ROLE: "site",
      BIND_ADDR: "127.0.0.1",
      PORT: "3042",
    });
    expect(env.ALLOW_INSECURE_LAN).toBeUndefined();
  });

  it("starts Windows PostgreSQL through pg_ctl's restricted-token path", () => {
    expect(postgresStartStrategy("win32")).toBe("pg_ctl");
    expect(postgresStartStrategy("linux")).toBe("embedded");
    const args = pgCtlStartArguments(
      "C:\\Users\\owner\\AppData\\Roaming\\Business Suite\\pgdata",
      "C:\\Users\\owner\\AppData\\Roaming\\Business Suite\\logs\\postgres.log",
      5544,
    );
    expect(args).toEqual([
      "start", "-D", "C:\\Users\\owner\\AppData\\Roaming\\Business Suite\\pgdata",
      "-l", "C:\\Users\\owner\\AppData\\Roaming\\Business Suite\\logs\\postgres.log",
      "-w", "-t", "90", "-o", "-p 5544 -c listen_addresses=127.0.0.1",
    ]);
    expect(args.join(" ")).not.toContain("0.0.0.0");
    expect(() => pgCtlStartArguments("data", "postgres.log", 0)).toThrow(/Invalid PostgreSQL port/);
  });

  it("writes one package-level signing status from electron-builder's BuildResult", async () => {
    expect(windowsSigningConfig.afterAllArtifactBuild).toBe("scripts/write-signing-status.js");
    expect(windowsSigningConfig.artifactBuildCompleted).toBeUndefined();
    const outDir = mkdtempSync(path.join(os.tmpdir(), "desktop-signing-status-"));
    const prior = process.env.WINDOWS_SIGNING_PROVIDER;
    const priorCandidate = process.env.CANDIDATE_COMMIT;
    process.env.WINDOWS_SIGNING_PROVIDER = "unsigned";
    process.env.CANDIDATE_COMMIT = "a".repeat(40);
    try {
      await writeSigningStatus({
        outDir,
        artifactPaths: [path.join(outDir, "Bizamiz Setup.exe"), path.join(outDir, "latest.yml")],
      });
      const report = JSON.parse(readFileSync(path.join(outDir, "windows-signing-status.json"), "utf8"));
      expect(report).toMatchObject({
        status: "UNSIGNED DEVELOPMENT",
        provider: "unsigned",
        artifacts: ["Bizamiz Setup.exe", "latest.yml"],
        commit: "a".repeat(40),
      });
    } finally {
      if (prior === undefined) delete process.env.WINDOWS_SIGNING_PROVIDER;
      else process.env.WINDOWS_SIGNING_PROVIDER = prior;
      if (priorCandidate === undefined) delete process.env.CANDIDATE_COMMIT;
      else process.env.CANDIDATE_COMMIT = priorCandidate;
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("passes secure posture without an insecure-LAN bypass", () => {
    const previous = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      expect(() => assertSecurePosture("site", "127.0.0.1", false)).not.toThrow();
      expect(() => assertSecurePosture("site", "0.0.0.0", false)).toThrow(/Production site deployment/);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = previous;
    }
  });

  /**
   * `playwright-core` ships a prebuilt `coreBundle.js` that requires
   * `chromium-bidi` subpaths which are not present in the npm tree, so esbuild
   * cannot resolve them and fails the entire desktop bundle. It stays external.
   *
   * This is a regression test with a real history: adding a background tick to
   * `server.ts` that reached the PDF export path pulled `playwright-core` into
   * the bundle for the first time and broke `npm run desktop:runtime`, taking
   * both the `verify-shippables` and `build-desktop-installer` workflows with
   * it — while every other gate stayed green, because nothing else compiles
   * `server.ts` with esbuild. Marking it external is safe precisely because
   * Next's standalone trace already stages the real package into the runtime's
   * `node_modules`, so the unbundled `require` resolves at run time.
   */
  it("keeps playwright-core out of the esbuild bundle", () => {
    const builder = readFileSync(
      path.join(process.cwd(), "scripts", "build-desktop-runtime.mjs"),
      "utf8",
    );
    const external = builder.match(/external:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
    expect(external).toContain('"playwright-core"');
    // The natives that were already unbundleable must not be dropped while
    // editing that list.
    for (const dependency of ['"pg-native"', '"bufferutil"', '"utf-8-validate"']) {
      expect(external).toContain(dependency);
    }
  });

  /**
   * The AMP validator strip ships a 3.83 MiB WebAssembly blob that only
   * `next export` / `next dev` reach. The builder removes the payload and the
   * comment there explains why `index.js` stays. That reasoning only holds as
   * long as no production-server file starts referencing the validator, so
   * this test re-checks the installed Next tree on every run: the reference
   * must stay confined to export/dev/build code. If a future Next wires AMP
   * validation into the production server, this fails here instead of shipping
   * a runtime that 500s on the first AMP request.
   */
  it("proves nothing in Next's production server references the stripped AMP validator", () => {
    const builder = readFileSync(
      path.join(process.cwd(), "scripts", "build-desktop-runtime.mjs"),
      "utf8",
    );
    expect(builder).toContain("amphtml-validator/validator_wasm.js");

    const nextDist = path.join(process.cwd(), "node_modules", "next", "dist");
    // Unit tests run after `npm ci`; a checkout without it has nothing to prove.
    if (!existsSync(nextDist)) return;

    const allowedRoots = [".", "export", "server/dev", "build", "esm"];
    const violations: string[] = [];
    const walk = (current: string) => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) {
          walk(absolute);
          continue;
        }
        if (!entry.name.endsWith(".js") && !entry.name.endsWith(".cjs")) continue;
        const relative = path.relative(nextDist, absolute).split(path.sep).join("/");
        // The validator package itself, and the build/dev-only code that is
        // allowed to reference it, are not runtime evidence.
        if (relative.startsWith("compiled/amphtml-validator/")) continue;
        const file = readFileSync(absolute, "utf8");
        if (!file.includes("amphtml-validator")) continue;
        const allowed = allowedRoots.some(
          (root) => root === "." ? !relative.includes("/") : relative.startsWith(`${root}/`),
        );
        if (!allowed) violations.push(relative);
      }
    };
    walk(nextDist);
    expect(violations, "AMP validator referenced outside build/dev/export code").toEqual([]);
  });

  /**
   * The desktop runtime builder strips Next's build-only Babel bundles and the
   * Google-font fallback tooling (including its 2.46 MiB metrics JSON).
   *
   * The reasoning in `scripts/build-desktop-runtime.mjs` only holds while the
   * production server never loads them: `next/font/local` is resolved at build
   * time, and the runtime's one Babel use is `compiled/babel/code-frame` for
   * stack traces. This re-checks the installed Next tree on every run so a
   * future Next that wires the compiler into the production server fails here
   * instead of shipping a runtime that 500s on the first request that needs it.
   */
  it("proves Next's production server never loads the stripped Babel or font tooling", () => {
    const builder = readFileSync(
      path.join(process.cwd(), "scripts", "build-desktop-runtime.mjs"),
      "utf8",
    );
    for (const removed of [
      "node_modules/next/dist/compiled/babel/bundle.js",
      "node_modules/next/dist/compiled/babel-packages/packages-bundle.js",
      "node_modules/next/dist/compiled/@next/font",
      "node_modules/next/dist/server/font-utils.js",
      "node_modules/next/dist/server/capsize-font-metrics.json",
      "node_modules/next/dist/compiled/next-devtools",
      "node_modules/next/dist/compiled/@vercel/nft",
      "node_modules/next/dist/compiled/postcss-preset-env",
      "node_modules/next/dist/compiled/cssnano-simple",
      "node_modules/next/dist/compiled/schema-utils3",
      "node_modules/next/dist/compiled/comment-json",
    ]) {
      expect(builder, `${removed} must stay in the stripped list`).toContain(removed);
    }

    const nextDist = path.join(process.cwd(), "node_modules", "next", "dist");
    if (!existsSync(nextDist)) return;

    const serverEntrypoints = [
      "server/next-server.js",
      "server/start-server.js",
      "server/next.js",
      "compiled/next-server/server.runtime.prod.js",
    ].filter((file) => existsSync(path.join(nextDist, file)));
    expect(serverEntrypoints.length).toBeGreaterThan(0);

    const buildOnly = [
      "compiled/babel/bundle",
      'compiled/babel"',
      "babel-packages",
      "capsize-font-metrics",
      "font-utils",
      "@next/font",
      "compiled/next-devtools",
      "compiled/@vercel/nft",
      "compiled/postcss-preset-env",
      "compiled/cssnano-simple",
      "compiled/schema-utils3",
      "compiled/comment-json",
    ];
    const violations: string[] = [];
    for (const file of serverEntrypoints) {
      const content = readFileSync(path.join(nextDist, file), "utf8");
      for (const needle of buildOnly) {
        if (content.includes(needle)) violations.push(`${file} references ${needle}`);
      }
    }
    expect(violations, "production server references stripped build-only Next payload").toEqual([]);
  });
});
