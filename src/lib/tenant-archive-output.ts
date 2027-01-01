import { createWriteStream, promises as fs } from "node:fs";

export function createTenantArchiveOutput(path: string) {
  const stream = createWriteStream(path, { flags: "wx", mode: 0o600 });
  let createdByInvocation = false;
  stream.once("open", () => {
    createdByInvocation = true;
  });
  return {
    stream,
    removeIfCreated: async () => {
      if (createdByInvocation) await fs.rm(path, { force: true }).catch(() => {});
    },
  };
}
