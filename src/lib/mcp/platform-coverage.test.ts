/**
 * Issue #1673 — platform-realm parity invariants.
 *
 * The coverage matrix drift test proves the committed document matches the map;
 * these tests prove the map and the platform tool registry cannot silently
 * diverge from each other:
 *
 *   - every platform MCP tool is accounted for in a coverage row (no orphan
 *     verbs that exist in the registry but nowhere in the matrix);
 *   - every verb the map names exists in the registry (the matrix builder
 *     reports these too, asserted here directly);
 *   - every tool has a unique name, a role-reachable capability and a schema
 *     whose required keys are declared;
 *   - an explicit decision status always carries its evidence in `note`, so a
 *     row cannot be excused as route-only without recording why.
 */
import { describe, expect, it } from "vitest";
import { CAPABILITIES_FOR, PLATFORM_ADMIN_ROLES } from "../platform-admin";
import { PLATFORM_COVERAGE } from "./coverage-map";
import { buildCoverageMatrix } from "./coverage-matrix";
import { PLATFORM_MCP_TOOLS } from "./platform-mcp";

describe("platform MCP registry invariants", () => {
  it("names every platform tool once, with a declared schema and a role-reachable capability", () => {
    const names = PLATFORM_MCP_TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    const reachable = new Set(
      PLATFORM_ADMIN_ROLES.flatMap((role) => CAPABILITIES_FOR(role)),
    );
    for (const tool of PLATFORM_MCP_TOOLS) {
      expect(tool.description.trim(), tool.name).not.toBe("");
      expect(reachable.has(tool.capability), `${tool.name} capability ${tool.capability}`).toBe(true);
      expect(tool.inputSchema.type, tool.name).toBe("object");
      for (const required of tool.inputSchema.required ?? []) {
        expect(
          Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, required),
          `${tool.name} requires undeclared property ${required}`,
        ).toBe(true);
      }
    }
  });

  it("accounts for every platform tool in the platform coverage map", () => {
    const listed = new Set(
      PLATFORM_COVERAGE.flatMap((row) => Object.values(row.ops ?? {}).flat()),
    );
    const orphans = PLATFORM_MCP_TOOLS.map((tool) => tool.name).filter((name) => !listed.has(name));
    expect(orphans).toEqual([]);

    const known = new Set(PLATFORM_MCP_TOOLS.map((tool) => tool.name));
    const unknown = [...listed].filter((name) => !known.has(name));
    expect(unknown).toEqual([]);
  });

  it("gives every explicit decision status a note recording the evidence", () => {
    const ids = PLATFORM_COVERAGE.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of PLATFORM_COVERAGE) {
      if (row.status) {
        expect(row.note?.trim(), `${row.id} status ${row.status} has no note`).toBeTruthy();
      }
    }
  });

  it("leaves no platform row with an unresolved MCP gap or partial status", () => {
    const result = buildCoverageMatrix();
    expect(result.errors).toEqual([]);
    expect(result.unclassified).toEqual([]);
    expect(result.stats.platformRows).toBe(PLATFORM_COVERAGE.length);
    expect(result.stats.platformGaps).toEqual([]);
  });
});
