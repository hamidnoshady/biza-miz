import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTenantArchiveOutput } from "./tenant-archive-output";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("tenant archive output cleanup", () => {
  it("preserves a pre-existing destination when exclusive open fails with EEXIST", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tenant-archive-output-"));
    tempDirs.push(dir);
    const destination = join(dir, "archive.json");
    const originalBytes = Buffer.from("original archive bytes");
    await writeFile(destination, originalBytes);

    const output = createTenantArchiveOutput(destination);
    const openError = await new Promise<Error>((resolve) => output.stream.once("error", resolve));
    expect((openError as NodeJS.ErrnoException).code).toBe("EEXIST");
    await output.removeIfCreated();

    expect(await readFile(destination)).toEqual(originalBytes);
  });
});
