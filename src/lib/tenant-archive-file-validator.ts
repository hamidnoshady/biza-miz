/**
 * Streaming validator for a decrypted tenant archive file.
 *
 * `verifyStoredArtifact` used to `fs.readFile` the whole decrypted archive and
 * `JSON.parse` it, which put the entire backup back into the serving process's
 * heap right after the streaming writer had carefully avoided that. This walks
 * the file chunk by chunk with an iterative JSON state machine and checks the
 * same structural rules as `parseTenantArchive`, without retaining row data.
 */
import { createReadStream } from "node:fs";
import {
  TENANT_ARCHIVE_MAGIC,
  TENANT_ARCHIVE_VERSION,
} from "./tenant-archive";

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const TOP_META = new Set(["magic", "version", "businessId", "capturedAt", "schemaVersion"]);
const NUMBER_CHARS = /[0-9eE+\-.]/;
const NUMBER_PATTERN = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
const INVALID = Symbol("invalid");

type Semantic = "top" | "tables" | "table" | "columns" | "rows" | "row" | "genericObject" | "genericArray";

interface Frame {
  type: "object" | "array";
  semantic: Semantic;
  state: "start" | "key" | "colon" | "value" | "commaOrEnd";
  currentKey?: string;
}

interface StringState {
  active: boolean;
  capture: boolean;
  isKey: boolean;
  value: string;
  escape: boolean;
  unicodeRemaining: number;
}

interface TokenState {
  active: boolean;
  kind: "number" | "literal";
  buffer: string;
}

interface CurrentTable {
  name: unknown;
  columns: string[];
  columnsSeen: boolean;
  rowsSeen: boolean;
}

export type ArchiveFileValidation =
  | { ok: true; tables: number; schemaVersion: number }
  | { ok: false; error: string };

export async function validateTenantArchiveFile(
  filePath: string,
  options: { allowedTables: ReadonlySet<string>; businessId?: string; maxSchemaVersion?: number },
): Promise<ArchiveFileValidation> {
  const stack: Frame[] = [];
  const top = new Map<string, unknown>();
  const seenTables = new Set<string>();
  let tablesSeen = false;
  let tableCount = 0;
  let currentTable: CurrentTable | null = null;
  let rowKeys: Set<string> | null = null;
  let pendingRowKeys: string[][] = [];
  let archiveSchemaVersion = 0;

  let started = false;
  let rootClosed = false;
  let sawNonWhitespace = false;
  let error: string | null = null;

  const stringState: StringState = {
    active: false,
    capture: false,
    isKey: false,
    value: "",
    escape: false,
    unicodeRemaining: 0,
  };
  const tokenState: TokenState = { active: false, kind: "number", buffer: "" };

  const fail = (code: string) => {
    error = code;
  };

  const pushObject = (semantic: Semantic) => {
    stack.push({ type: "object", semantic, state: "start" });
  };
  const pushArray = (semantic: Semantic) => {
    stack.push({ type: "array", semantic, state: "start" });
  };

  const startString = (capture: boolean, isKey: boolean) => {
    stringState.active = true;
    stringState.capture = capture;
    stringState.isKey = isKey;
    stringState.value = "";
    stringState.escape = false;
    stringState.unicodeRemaining = 0;
  };

  const startToken = (ch: string) => {
    tokenState.active = true;
    tokenState.buffer = ch;
    tokenState.kind = ch === "t" || ch === "f" || ch === "n" ? "literal" : "number";
  };

  const handleScalar = (frame: Frame, kind: "string" | "number" | "literal", raw: string | undefined) => {
    if (frame.semantic === "top") {
      const key = frame.currentKey ?? "";
      if (!TOP_META.has(key)) return;
      if (kind === "string") top.set(key, raw ?? "");
      else if (kind === "number") top.set(key, Number(raw));
      else if (raw === "null") top.set(key, null);
      else top.set(key, raw === "true");
      return;
    }
    if (frame.semantic === "table") {
      if (frame.currentKey === "name") {
        if (kind === "string") currentTable!.name = raw ?? "";
        else if (kind === "number") currentTable!.name = Number(raw);
        else currentTable!.name = raw === "null" ? null : raw === "true";
      }
      return;
    }
    if (frame.semantic === "columns") {
      if (kind === "string") {
        const name = raw ?? "";
        if (!IDENTIFIER.test(name) || currentTable!.columns.includes(name)) {
          fail("archive_columns_invalid");
          return;
        }
        currentTable!.columns.push(name);
      }
      return;
    }
  };

  const finalizeTop = () => {
    const magic = top.get("magic");
    if (magic !== TENANT_ARCHIVE_MAGIC) return fail("archive_magic_invalid");
    const version = top.get("version");
    if (version !== TENANT_ARCHIVE_VERSION) {
      return fail(typeof version === "number" && version > TENANT_ARCHIVE_VERSION
        ? "archive_version_too_new"
        : "archive_version_unsupported");
    }
    const businessId = top.get("businessId");
    if (typeof businessId !== "string" || !businessId) return fail("archive_business_missing");
    if (options.businessId && businessId !== options.businessId) return fail("archive_business_mismatch");
    const capturedAt = top.get("capturedAt");
    if (typeof capturedAt !== "string" || Number.isNaN(Date.parse(capturedAt))) {
      return fail("archive_captured_at_invalid");
    }
    const schemaVersion = top.get("schemaVersion");
    if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 1) {
      return fail("archive_schema_invalid");
    }
    if (options.maxSchemaVersion !== undefined && (schemaVersion as number) > options.maxSchemaVersion) {
      return fail("archive_schema_newer_than_installation");
    }
    archiveSchemaVersion = schemaVersion as number;
    if (!tablesSeen || tableCount === 0) return fail("archive_tables_missing");
  };

  const closeContainer = (frame: Frame) => {
    stack.pop();
    if (frame.semantic === "top") {
      finalizeTop();
      rootClosed = true;
      return;
    }
    if (frame.semantic === "table") {
      const table = currentTable;
      if (!table || typeof table.name !== "string" || !IDENTIFIER.test(table.name)) {
        return fail("archive_table_invalid");
      }
      if (!options.allowedTables.has(table.name)) return fail(`archive_table_not_allowed:${table.name}`);
      if (seenTables.has(table.name)) return fail("archive_table_duplicate");
      if (!table.columnsSeen || table.columns.length === 0) return fail("archive_columns_invalid");
      if (!table.rowsSeen) return fail("archive_rows_invalid");
      if (pendingRowKeys.some((keys) => keys.length !== table.columns.length || keys.some((key) => !table.columns.includes(key)))) {
        return fail("archive_row_columns_mismatch");
      }
      seenTables.add(table.name);
      tableCount += 1;
      currentTable = null;
      pendingRowKeys = [];
      return;
    }
    if (frame.semantic === "row") {
      const columns = currentTable?.columns ?? [];
      if (!rowKeys) return fail("archive_row_columns_mismatch");
      if (currentTable?.columnsSeen && (rowKeys.size !== columns.length || [...rowKeys].some((key) => !columns.includes(key)))) {
        return fail("archive_row_columns_mismatch");
      }
      if (!currentTable?.columnsSeen) pendingRowKeys.push([...rowKeys]);
      rowKeys = null;
    }
  };

  const parseValueStart = (ch: string, frame: Frame, key: string | undefined) => {
    frame.state = "commaOrEnd";
    const generic = () => {
      if (ch === "{") return pushObject("genericObject");
      if (ch === "[") return pushArray("genericArray");
      if (ch === '"') return startString(false, false);
      if (ch === "t" || ch === "f" || ch === "n" || ch === "-" || (ch >= "0" && ch <= "9")) {
        return startToken(ch);
      }
      fail("archive_not_json");
    };

    if (frame.semantic === "genericObject" || frame.semantic === "genericArray") {
      generic();
      return;
    }
    if (frame.semantic === "tables") {
      if (ch !== "{") return fail("archive_table_invalid");
      currentTable = { name: INVALID, columns: [], columnsSeen: false, rowsSeen: false };
      pushObject("table");
      return;
    }
    if (frame.semantic === "columns") {
      if (ch !== '"') return fail("archive_columns_invalid");
      startString(true, false);
      return;
    }
    if (frame.semantic === "rows") {
      if (ch !== "{") return fail("archive_row_invalid");
      rowKeys = new Set();
      pushObject("row");
      return;
    }
    if (frame.semantic === "row") {
      generic();
      return;
    }
    if (frame.semantic === "top") {
      if (key === "tables") {
        if (ch !== "[") return fail("archive_tables_missing");
        tablesSeen = true;
        pushArray("tables");
        return;
      }
      const meta = TOP_META.has(key ?? "");
      if (ch === "{") {
        if (meta) top.set(key!, INVALID);
        pushObject("genericObject");
        return;
      }
      if (ch === "[") {
        if (meta) top.set(key!, INVALID);
        pushArray("genericArray");
        return;
      }
      if (ch === '"') return startString(meta, false);
      if (ch === "t" || ch === "f" || ch === "n" || ch === "-" || (ch >= "0" && ch <= "9")) {
        return startToken(ch);
      }
      fail("archive_not_json");
      return;
    }
    if (frame.semantic === "table") {
      if (key === "columns") {
        if (ch !== "[") return fail("archive_columns_invalid");
        currentTable!.columnsSeen = true;
        pushArray("columns");
        return;
      }
      if (key === "rows") {
        if (ch !== "[") return fail("archive_rows_invalid");
        currentTable!.rowsSeen = true;
        pushArray("rows");
        return;
      }
      if (key === "name") {
        if (ch === '"') return startString(true, false);
        if (ch === "{" || ch === "[") {
          currentTable!.name = INVALID;
          if (ch === "{") pushObject("genericObject");
          else pushArray("genericArray");
          return;
        }
        if (ch === "t" || ch === "f" || ch === "n" || ch === "-" || (ch >= "0" && ch <= "9")) {
          return startToken(ch);
        }
        fail("archive_not_json");
        return;
      }
      generic();
    }
  };

  const finishString = () => {
    const captured = stringState.capture;
    const isKey = stringState.isKey;
    const value = stringState.value;
    stringState.active = false;
    const frame = stack.at(-1);
    if (!frame) return fail("archive_not_json");
    if (isKey) {
      frame.currentKey = captured ? value : "";
      frame.state = "colon";
      if (frame.semantic === "row") {
        const columns = currentTable?.columns ?? [];
        const key = frame.currentKey;
        if ((currentTable?.columnsSeen && !columns.includes(key)) || !rowKeys || rowKeys.has(key)) {
          fail("archive_row_columns_mismatch");
        } else {
          rowKeys.add(key);
        }
      }
      return;
    }
    handleScalar(frame, "string", captured ? value : undefined);
  };

  const finishToken = () => {
    const { kind, buffer } = tokenState;
    tokenState.active = false;
    tokenState.buffer = "";
    if (kind === "literal") {
      if (buffer !== "true" && buffer !== "false" && buffer !== "null") return fail("archive_not_json");
      const frame = stack.at(-1);
      if (frame) handleScalar(frame, "literal", buffer);
      return;
    }
    if (!NUMBER_PATTERN.test(buffer)) return fail("archive_not_json");
    const frame = stack.at(-1);
    if (frame) handleScalar(frame, "number", buffer);
  };

  const stream = createReadStream(filePath, { encoding: "utf8" });
  try {
    for await (const chunk of stream) {
      for (let i = 0; i < chunk.length; i += 1) {
        if (error) break;
        const ch = chunk[i];

        if (stringState.active) {
          if (stringState.unicodeRemaining > 0) {
            if (!/[0-9a-fA-F]/.test(ch)) {
              fail("archive_not_json");
              break;
            }
            if (stringState.capture) stringState.value += ch;
            stringState.unicodeRemaining -= 1;
            if (stringState.unicodeRemaining === 0 && stringState.capture) {
              const hex = stringState.value.slice(-4);
              stringState.value = stringState.value.slice(0, -4) + String.fromCharCode(parseInt(hex, 16));
            }
            continue;
          }
          if (stringState.escape) {
            if (ch === "u") {
              stringState.unicodeRemaining = 4;
            } else if ('"\\/bfnrt'.includes(ch)) {
              if (stringState.capture) {
                const decoded: Record<string, string> = { "\"": "\"", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
                stringState.value += decoded[ch];
              }
            } else {
              fail("archive_not_json");
              break;
            }
            stringState.escape = false;
            continue;
          }
          if (ch === "\\") {
            stringState.escape = true;
            continue;
          }
          if (ch === '"') {
            finishString();
            continue;
          }
          if (ch.charCodeAt(0) < 0x20) {
            fail("archive_not_json");
            break;
          }
          if (stringState.capture) stringState.value += ch;
          continue;
        }

        if (tokenState.active) {
          if (tokenState.kind === "number") {
            if (NUMBER_CHARS.test(ch)) {
              tokenState.buffer += ch;
              if (tokenState.buffer.length > 1024) {
                fail("archive_not_json");
                break;
              }
              continue;
            }
            finishToken();
            i -= 1;
            continue;
          }
          if (/[a-zA-Z]/.test(ch)) {
            tokenState.buffer += ch;
            if (tokenState.buffer.length > 5) {
              fail("archive_not_json");
              break;
            }
            continue;
          }
          finishToken();
          i -= 1;
          continue;
        }

        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") continue;
        sawNonWhitespace = true;

        if (!started) {
          if (ch === "{") {
            pushObject("top");
            started = true;
            continue;
          }
          if (ch === "[" || ch === '"' || ch === "-" || (ch >= "0" && ch <= "9") ||
              ch === "t" || ch === "f" || ch === "n") {
            fail("archive_not_object");
          } else {
            fail("archive_not_json");
          }
          continue;
        }
        if (rootClosed) {
          fail("archive_not_json");
          continue;
        }

        const frame = stack.at(-1);
        if (!frame) {
          fail("archive_not_json");
          continue;
        }

        if (frame.type === "object") {
          if (frame.state === "start" || frame.state === "key") {
            if (frame.state === "start" && ch === "}") {
              closeContainer(frame);
              continue;
            }
            if (ch === '"') {
              const captureKey = frame.semantic === "top" || frame.semantic === "table" || frame.semantic === "row";
              startString(captureKey, true);
              continue;
            }
            fail(frame.semantic === "table" ? "archive_table_invalid" : "archive_not_json");
            continue;
          }
          if (frame.state === "colon") {
            if (ch === ":") frame.state = "value";
            else fail("archive_not_json");
            continue;
          }
          if (frame.state === "value") {
            parseValueStart(ch, frame, frame.currentKey);
            continue;
          }
          if (frame.state === "commaOrEnd") {
            if (ch === ",") {
              frame.state = "key";
            } else if (ch === "}") {
              closeContainer(frame);
            } else {
              fail("archive_not_json");
            }
            continue;
          }
        } else {
          if (frame.state === "start") {
            if (ch === "]") {
              closeContainer(frame);
              continue;
            }
            parseValueStart(ch, frame, undefined);
            continue;
          }
          if (frame.state === "value") {
            parseValueStart(ch, frame, undefined);
            continue;
          }
          if (frame.state === "commaOrEnd") {
            if (ch === ",") {
              frame.state = "value";
            } else if (ch === "]") {
              closeContainer(frame);
            } else {
              fail("archive_not_json");
            }
            continue;
          }
          fail("archive_not_json");
        }
      }
      if (error) {
        stream.destroy();
        break;
      }
    }
  } catch {
    if (!error) fail("archive_not_json");
  }

  if (error) return { ok: false, error };
  if (stringState.active || tokenState.active) {
    if (tokenState.active) finishToken();
    if (error) return { ok: false, error };
    if (stringState.active) return { ok: false, error: "archive_not_json" };
  }
  if (!sawNonWhitespace) return { ok: false, error: "archive_empty" };
  if (!started || !rootClosed || stack.length > 0) return { ok: false, error: "archive_not_json" };
  if (error) return { ok: false, error };
  return { ok: true, tables: tableCount, schemaVersion: archiveSchemaVersion };
}
