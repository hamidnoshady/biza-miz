#!/usr/bin/env node
/**
 * Builds the positively selected runtime consumed by the Electron installer.
 *
 * The old installer copied the repository's entire root node_modules, raw src,
 * TypeScript scripts and build cache. This builder starts from Next's traced
 * standalone server and adds only the custom WebSocket/background server,
 * compiled provisioning helpers, migrations and public assets.
 */
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextDir = path.join(root, ".next");
const standaloneDir = path.join(nextDir, "standalone");
const outDir = path.join(root, ".desktop-runtime");
const require = createRequire(import.meta.url);
const { nodeFileTrace } = require("next/dist/compiled/@vercel/nft");
const { stripNextTraceMetadata } = require("./desktop/strip-next-trace-metadata.cjs");
const { compactRuntimeJson } = require("./desktop/compact-runtime-json.cjs");
const { compactNextClientManifests } = require("./desktop/compact-next-client-manifests.cjs");
const { assertNoCentralRoutes, removeCentralRoutes } = require("./desktop/central-route-exclusions.cjs");
const {
  assertNoRawTypeScript,
  removeTracedSourceCopies,
} = require("./desktop/traced-source-exclusions.cjs");

function required(relativePath, explanation) {
  const absolute = path.join(root, relativePath);
  if (!existsSync(absolute)) {
    throw new Error(`${relativePath} is missing (${explanation})`);
  }
  return absolute;
}

async function directoryBytes(directory) {
  let total = 0;
  const { readdir } = await import("node:fs/promises");
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await directoryBytes(full);
    else if (entry.isFile()) total += (await stat(full)).size;
  }
  return total;
}

async function compile(entryPoint, outfile, extraDefine = {}) {
  return build({
    absWorkingDir: root,
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    sourcemap: false,
    legalComments: "none",
    // Whitespace and syntax only, never identifier renaming: the bundle is an
    // unattended server whose error names and stack shapes are read in support,
    // so it stays readable while losing the formatting bytes (about 3.4 MiB of
    // the staged runtime, measured 2026-10-10).
    minifyWhitespace: true,
    minifySyntax: true,
    // Imported CLI modules contain direct-execution guards. In CJS output an
    // unbound import.meta.url becomes undefined and fileURLToPath throws before
    // our compiled entry can call main(). A stable non-entry URL keeps every
    // imported guard false without retaining a TypeScript loader. It includes a
    // drive letter because Node's Windows fileURLToPath rejects POSIX-only
    // file:/// paths; POSIX accepts this as /C:/..., so one value is portable.
    define: {
      "import.meta.url": JSON.stringify("file:///C:/__desktop_bundle_dependency__.ts"),
      ...extraDefine,
    },
    metafile: true,
    // `playwright-core` joins the other unbundleable natives: its prebuilt
    // `coreBundle.js` requires `chromium-bidi` subpaths that are not installed
    // (they ship inside the browser driver, not the npm tree), so esbuild
    // cannot resolve them and fails the whole build. It is reachable from the
    // custom server through the PDF export path, and Next's standalone trace
    // already stages the real package into the runtime's node_modules — so
    // leaving the require unbundled resolves correctly at run time, which is
    // exactly how the reports PDF route has always used it.
    // `@aws-sdk/client-s3` is the same shape: unzipper 0.12.5 optionally
    // requires it inside its S3 open() path, which this product never calls,
    // so the require stays unbundled and is only resolved if it is ever used.
    external: [
      "next",
      "next/*",
      "pg-native",
      "bufferutil",
      "utf-8-validate",
      "playwright-core",
      "@aws-sdk/client-s3",
    ],
    logLevel: "warning",
    logOverride: { "empty-import-meta": "silent" },
  });
}

async function stageExternalNextEntrypoints(serverBundlePath) {
  const bundle = await readFile(serverBundlePath, "utf8");
  const specifiers = [
    ...new Set(
      [...bundle.matchAll(/require\(["'](next\/[A-Za-z0-9._/-]+)["']\)/g)].map((match) => match[1]),
    ),
  ].sort();
  if (specifiers.length === 0) return;

  // These package subpaths originate in the separately bundled custom server,
  // so Next's standalone trace does not always include their package-root
  // shims and transitive targets. A development checkout masks the omission by
  // falling through to its parent node_modules; packaged resources cannot.
  // Trace only the concrete external subpaths emitted by esbuild, then overlay
  // their positively selected Next files on the standalone runtime.
  const traceEntry = path.join(outDir, "bin", ".next-runtime-entry.cjs");
  await writeFile(traceEntry, `${specifiers.map((specifier) => `require(${JSON.stringify(specifier)});`).join("\n")}\n`);
  try {
    const trace = await nodeFileTrace([path.relative(root, traceEntry)], {
      base: root,
      processCwd: root,
      mixedModules: true,
    });
    if (trace.warnings.size > 0) {
      throw new Error(`Next runtime entry trace warnings: ${[...trace.warnings].map(String).join("; ")}`);
    }
    for (const tracedPath of trace.fileList) {
      // @vercel/nft returns native separators, so Windows traces use `\\`.
      // Normalize before applying the allowlist and joining the staged path.
      const relative = tracedPath.replace(/\\/g, "/");
      if (!relative.startsWith("node_modules/next/")) continue;
      const destination = path.join(outDir, relative);
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(path.join(root, relative), destination);
    }
  } finally {
    await rm(traceEntry, { force: true });
  }
}

async function main() {
  required(".next/BUILD_ID", "run npm run build first");
  required(".next/standalone", "next.config.ts must keep output: standalone");
  required(".next/static", "production client assets were not built");
  required("public/windows/cafe-pos-print-connector.ps1", "the Windows print connector is a shipped capability");
  required("public/favicon.ico", "the canonical Windows installer icon is generated from public/icon.svg");

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  // Next's node-file-traced server dependency graph. This contains only the
  // runtime node_modules files reached by production routes, not root deps.
  await cp(standaloneDir, outDir, { recursive: true });
  const removedTraceMetadata = await stripNextTraceMetadata(outDir);
  console.log(`Removed ${removedTraceMetadata} build-only Next.js trace manifests from the desktop runtime`);
  await mkdir(path.join(outDir, ".next"), { recursive: true });
  await cp(path.join(nextDir, "static"), path.join(outDir, ".next", "static"), { recursive: true });
  await cp(path.join(root, "public"), path.join(outDir, "public"), { recursive: true });
  await cp(path.join(root, "migrations"), path.join(outDir, "migrations"), { recursive: true });

  /*
   * Issue #1194 — a desktop install is a *site*. Middleware answers 404 for
   * `/platform/*` and `/api/platform/*`, but a hidden route is not an absent
   * one: the console's pages, API handlers and client chunks were still in the
   * signed payload. Delete them here, then fail the build if any survived, so
   * the trust boundary is the file system and not a request-time check a
   * patched process could skip. Only the `platform` segments are removed;
   * setup, activation, sync, auth and every tenant route stay.
   */
  const centralExclusions = await removeCentralRoutes(outDir);
  await assertNoCentralRoutes(outDir);
  console.log(
    `Excluded Central Superadmin routes from the desktop runtime: ${centralExclusions.filesRemoved} file(s), ` +
      `${(centralExclusions.bytesRemoved / 1024 / 1024).toFixed(1)} MiB, ${centralExclusions.manifestEntriesRemoved} manifest entr(ies)`,
  );

  /*
   * Issue #1194 — Next's node-file-trace can copy the original TypeScript of a
   * dynamically imported module into the standalone runtime. The compiled
   * server chunk is what executes, so the copy is dead weight, and in the
   * 1.0.202 payload it was `src/lib/billing/entitlement/outbox-service.ts` —
   * a Central billing-entitlement client whose source a site installer has no
   * reason to disclose. Remove our raw source, keep runtime assets (fonts),
   * and fail the build if any TypeScript survives anywhere else.
   */
  const tracedSource = await removeTracedSourceCopies(outDir);
  await assertNoRawTypeScript(outDir);
  console.log(
    `Removed ${tracedSource.filesRemoved} traced TypeScript source file(s) ` +
      `(${tracedSource.bytesRemoved} bytes) from the desktop runtime`,
  );

  // Next's conservative package-level trace reaches its optional TypeScript
  // config loader even though this staged runtime has no TS config or source.
  // Remove only top-level development packages; never use recursive globs that
  // could strip next/dist/lib/typescript or another nested production file.
  for (const packagePath of [
    "node_modules/typescript",
    "node_modules/tsx",
    "node_modules/vitest",
    "node_modules/@vitest",
    "node_modules/@types",
    "node_modules/tailwindcss",
    "node_modules/@tailwindcss",
  ]) {
    await rm(path.join(outDir, packagePath), { recursive: true, force: true });
  }

  /*
   * Drop Next's bundled AMP validator wasm (~3.9 MiB).
   *
   * In the installed Next it is reached from exactly two places, neither of
   * which this runtime can execute: `server/dev/next-dev-server.js` (the dev
   * server — `node_modules/next/dist/server` has no other caller, and the
   * production server never loads that file) and `export/routes/pages.js`
   * (the `next export` build path). This app configures no AMP pages. The
   * file still lands in the trace because node-file-trace follows the dev
   * server's require graph, which is also why `typescript` and `tsx` appear
   * above despite never being loaded.
   *
   * Only the wasm payload is removed, not the package: `index.js` stays, so a
   * stray `require("next/dist/compiled/amphtml-validator")` can still resolve
   * and the failure mode — if the unreachable path were ever taken — is the
   * validator call that needs the file, not a module-not-found at boot.
   *
   * This is the same trade as the `.nft.json` strip below: dead bytes out,
   * instead of raising a budget. The installed payload measured 644.030 MiB on
   * main (artifact of run 39520448423) against a 644 MiB gate — already 0.03
   * MiB over before this branch added anything — so the gate was being held by
   * bytes nothing here loads.
   */
  await rm(path.join(outDir, "node_modules/next/dist/compiled/amphtml-validator/validator_wasm.js"), {
    force: true,
  });

  /*
   * Drop Next's build-only compiler and font-tooling payload (8.5 MiB).
   *
   * `@babel/core`'s compiled bundle (`babel/bundle.js`, 1.30 MiB),
   * `babel-packages/packages-bundle.js` (1.47 MiB) and the whole
   * `@next/font` package (1.25 MiB, including its `fontkit` binary and the
   * Google font catalogue) are reached only from `next/dist/build/*` and
   * `next/dist/cli/*`; the product uses `next/font/local`, whose CSS and
   * fallback metrics are generated at build time. The production server's
   * only Babel reference is `compiled/babel/code-frame` (kept) for stack
   * traces, so nothing here can load at runtime.
   *
   * `server/font-utils.js` and its 2.46 MiB `capsize-font-metrics.json` exist
   * for the Google-font fallback path and are only required by the removed
   * `@next/font/dist/google` loader. They still land in the trace because the
   * tracer follows the build/dev graph (the same reason the dev packages
   * below are stripped).
   *
   * This is the same dead-byte trade as the AMP validator above:
   * `desktop-runtime-posture.test.ts` proves no production server file
   * references any of these paths, and the installer's 177 MiB release gate
   * stays untouched.
   */
  for (const relative of [
    "node_modules/next/dist/compiled/babel/bundle.js",
    "node_modules/next/dist/compiled/babel-packages/packages-bundle.js",
    "node_modules/next/dist/compiled/@next/font",
    "node_modules/next/dist/server/font-utils.js",
    "node_modules/next/dist/server/capsize-font-metrics.json",
    // Remaining compiled packages reached only from `next/dist/build/*`,
    // `next/dist/lib/{eslint,typescript}` or the `.dev.js` server runtimes.
    // None is referenced by the production server entry points the posture
    // test checks; they are ~2 MiB of dead bytes the tracer dragged in.
    "node_modules/next/dist/compiled/next-devtools",
    "node_modules/next/dist/compiled/@vercel/nft",
    "node_modules/next/dist/compiled/postcss-preset-env",
    "node_modules/next/dist/compiled/cssnano-simple",
    "node_modules/next/dist/compiled/schema-utils3",
    "node_modules/next/dist/compiled/comment-json",
  ]) {
    await rm(path.join(outDir, relative), { recursive: true, force: true });
  }

  // Never inherit a cache from standalone output if Next starts tracing one in
  // a future release. Static/server output is retained; only rebuildable cache
  // is forbidden.
  await rm(path.join(outDir, ".next", "cache"), { recursive: true, force: true });

  /*
   * Drop the node-file-trace manifests. `*.nft.json` is the bundler's record of
   * which files each entrypoint reached — it is what *produced* the traced
   * node_modules tree staged above, and once that tree exists the manifest has
   * no reader. Nothing in Next's runtime server loads it (`start-server.js`,
   * `next-server.js` and `next.js` never mention it); only `next/dist/build/*`
   * does, and this runtime never runs a build. Neither this repository nor the
   * Electron shell references the files.
   *
   * Unlike the dev-package strip below this is a recursive walk on purpose: the
   * manifests sit next to every traced entrypoint, deep inside `.next/server`
   * and the staged `node_modules`. The suffix is unambiguous — `.nft.json` is
   * only ever emitted by the tracer — so a recursive match cannot reach a
   * production file the way a recursive package glob could.
   *
   * At the time of writing this is ~1,070 files and ~11 MiB, which is the
   * difference between the staged runtime fitting its pre-package budget and
   * the installed payload fitting its own. It removes dead weight rather than
   * raising either limit.
   */
  const { readdir: readdirForTrace } = await import("node:fs/promises");
  let traceManifestsRemoved = 0;
  async function removeTraceManifests(current) {
    for (const entry of await readdirForTrace(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) await removeTraceManifests(absolute);
      else if (entry.name.endsWith(".nft.json")) {
        await rm(absolute, { force: true });
        traceManifestsRemoved += 1;
      }
    }
  }
  await removeTraceManifests(outDir);

  // These are live RSC runtime data, unlike *.nft.json above. Keep every
  // manifest and verify identical evaluated data while compacting its syntax.
  const clientManifests = await compactNextClientManifests(outDir);
  console.log(`Compacted ${clientManifests.files} Next client-reference manifests: ${clientManifests.bytesBefore} -> ${clientManifests.bytesAfter} bytes (saved ${clientManifests.bytesBefore - clientManifests.bytesAfter} bytes)`);

  const binDir = path.join(outDir, "bin");
  await mkdir(binDir, { recursive: true });
  const serverBundlePath = path.join(binDir, "server.cjs");
  const [serverBuild, migrateBuild, deriveBuild, privilegedBuild] = await Promise.all([
    compile("server.ts", serverBundlePath, {
      "process.env.DEPLOYMENT_ROLE": JSON.stringify("site"),
    }),
    compile("scripts/desktop/migrate-entry.ts", path.join(binDir, "migrate.cjs")),
    compile(
      "scripts/desktop/derive-runtime-database-url-entry.ts",
      path.join(binDir, "derive-runtime-database-url.cjs"),
    ),
    compile(
      "scripts/desktop/privileged-operation-entry.ts",
      path.join(binDir, "privileged-operation.cjs"),
    ),
  ]);
  await stageExternalNextEntrypoints(serverBundlePath);

  // Run after the final dependency overlay so an upstream trace cannot restore
  // pretty-printed copies. Preserve all font metrics and executable code.
  const compactedJson = await compactRuntimeJson(outDir);
  console.log(`Compacted ${compactedJson.files} runtime JSON assets (${compactedJson.bytesSaved} bytes removed)`);

  const sourcePackage = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const manifest = {
    name: "business-suite-desktop-runtime",
    private: true,
    version: sourcePackage.version,
    engines: { node: ">=24" },
    desktopRuntime: {
      format: 1,
      server: "bin/server.cjs",
      migrate: "bin/migrate.cjs",
      deriveDatabaseUrl: "bin/derive-runtime-database-url.cjs",
      privilegedOperation: "bin/privileged-operation.cjs",
      nextBuildId: (await readFile(path.join(nextDir, "BUILD_ID"), "utf8")).trim(),
    },
  };
  await writeFile(path.join(outDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const forbidden = [
    "scripts",
    "tsconfig.json",
    "next.config.ts",
    ".next/cache",
    "coverage",
    "test-results",
    "playwright-report",
    ".git",
  ];
  for (const relative of forbidden) {
    if (existsSync(path.join(outDir, relative))) {
      throw new Error(`forbidden desktop runtime path was staged: ${relative}`);
    }
  }

  if (existsSync(path.join(outDir, "src"))) {
    const { readdir } = await import("node:fs/promises");
    const sourceFiles = [];
    async function collectSource(current) {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) await collectSource(absolute);
        else sourceFiles.push(path.relative(outDir, absolute).replace(/\\/g, "/"));
      }
    }
    await collectSource(path.join(outDir, "src"));
    const unexpected = sourceFiles.filter((file) => {
      if (file.startsWith("src/app/fonts/") && /\.(woff2?|ttf|otf)$/i.test(file)) return false;
      return true;
    });
    if (unexpected.length) throw new Error(`unexpected raw source was traced: ${unexpected.join(", ")}`);
  }

  for (const packageName of ["typescript", "tsx", "vitest", "tailwindcss", "@vitest", "@types"]) {
    if (existsSync(path.join(outDir, "node_modules", packageName))) {
      throw new Error(`development-only package leaked into desktop runtime: ${packageName}`);
    }
  }

  const runtimeBytes = await directoryBytes(outDir);
  const report = {
    generatedAt: new Date().toISOString(),
    bytes: runtimeBytes,
    mebibytes: Number((runtimeBytes / 1024 / 1024).toFixed(1)),
    clientManifests,
    centralExclusions,
    inputs: {
      serverBundleFiles: Object.keys(serverBuild.metafile.inputs).length,
      migrateBundleFiles: Object.keys(migrateBuild.metafile.inputs).length,
      deriveBundleFiles: Object.keys(deriveBuild.metafile.inputs).length,
      privilegedBundleFiles: Object.keys(privilegedBuild.metafile.inputs).length,
    },
  };
  await writeFile(path.join(outDir, "runtime-build.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Desktop runtime staged at ${path.relative(root, outDir)} (${report.mebibytes} MiB)`);
}

main().catch((error) => {
  const message = `desktop runtime build failed: ${error instanceof Error ? error.message : String(error)}`;
  console.error(message);
  // Surface the cause in the check annotation as well as the full job log.
  // Escape workflow-command control characters so paths/errors cannot inject
  // another command. This does not change the packaging failure or its gate.
  if (process.env.GITHUB_ACTIONS === "true") {
    const escaped = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.error(`::error title=Desktop runtime staging::${escaped}`);
  }
  process.exit(1);
});
