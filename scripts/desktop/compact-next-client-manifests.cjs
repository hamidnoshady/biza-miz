const { readdir, readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { runInNewContext } = require("node:vm");
const { transform } = require("esbuild");

function manifestData(source, filename) {
  // Next's evalManifest also evaluates these generated scripts in a fresh VM
  // without require(). They are runtime data, NOT disposable trace metadata.
  const context = Object.create(null);
  runInNewContext(source, context, { filename, timeout: 1000 });
  const manifest = context.__RSC_MANIFEST;
  if (!manifest || typeof manifest !== "object" || Object.keys(manifest).length !== 1) {
    throw new Error(`Unexpected Next client-reference manifest: ${filename}`);
  }
  // Next emits this payload with JSON.stringify. Compare every route, mapping,
  // chunk, CSS path and flag after printing, not just the script's byte count.
  return JSON.stringify(manifest);
}

// The generated payload is canonical JSON. Match complete string literals,
// including escaped quotes, and leave object keys alone.
const jsonString = /"(?:[^"\\]|\\.)*"(:)?/g;

function withSharedStrings(serialized) {
  const counts = new Map();
  for (const [match, colon] of serialized.matchAll(jsonString)) {
    if (colon || match.length < 24) continue;
    counts.set(match, (counts.get(match) ?? 0) + 1);
  }

  const strings = [];
  const indexes = new Map();
  for (const [literal, count] of counts) {
    if (count < 2) continue;
    indexes.set(literal, strings.length);
    strings.push(literal);
  }
  if (strings.length === 0) return null;

  const payload = serialized.replace(jsonString, (literal, colon) => {
    const index = colon ? undefined : indexes.get(literal);
    return index === undefined ? literal : "s[" + index + "]";
  });
  // Each script keeps its dictionary private. Only strings are shared, so
  // mappings and arrays are still independent objects in Next's loader.
  return "{const s=[" + strings.join(",") + "];Object.assign(globalThis.__RSC_MANIFEST||={},"
    + payload + ")}";
}

const printOptions = {
  loader: "js",
  target: "node24",
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
  legalComments: "inline",
  charset: "utf8",
};

/**
 * Next emits a JSON-shaped JS manifest for every app page AND route handler.
 * Quoted property names/boolean literals are repeated across thousands of
 * entries, even though the JSON whitespace is already compact. Compact only
 * their JS representation when staging desktop resources. Never delete these
 * manifests (including API manifests: Next uses them for `use cache`), rename
 * identifiers, rewrite paths, or change the original standalone/web build.
 */
async function compactNextClientManifests(runtimeDirectory) {
  const appDirectory = path.join(path.resolve(runtimeDirectory), ".next", "server", "app");
  const report = { files: 0, bytesBefore: 0, bytesAfter: 0 };

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(filename);
      } else if (entry.isFile() && entry.name.endsWith("_client-reference-manifest.js")) {
        const original = await readFile(filename, "utf8");
        const expected = manifestData(original, filename);
        const printed = await transform(original, printOptions);
        if (printed.warnings.length || manifestData(printed.code, filename) !== expected) {
          throw new Error(`Next client-reference manifest changed during compaction: ${filename}`);
        }
        let smallest = printed.code;
        const shared = withSharedStrings(expected);
        if (shared) {
          const candidate = await transform(shared, printOptions);
          if (candidate.warnings.length === 0 &&
              Buffer.byteLength(candidate.code) < Buffer.byteLength(smallest) &&
              manifestData(candidate.code, filename) === expected) {
            smallest = candidate.code;
          }
        }
        const before = Buffer.byteLength(original);
        const after = Buffer.byteLength(smallest);
        // Already compact output should remain byte-identical, not grow.
        if (after < before) await writeFile(filename, smallest);
        report.files += 1;
        report.bytesBefore += before;
        report.bytesAfter += Math.min(before, after);
      }
    }
  }

  // A missing app tree indicates an incomplete/wrong build. Fail packaging
  // rather than silently skip the optimization and conceal that problem.
  await walk(appDirectory);
  return report;
}

module.exports = { compactNextClientManifests };
