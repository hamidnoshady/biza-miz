import { describe, expect, it } from "vitest";
import {
  isStockMovementType,
  movementDirection,
  movementTypeLabel,
} from "./stock-movements";

describe("stock movement vocabulary", () => {
  it("labels every movement type the database enum defines", () => {
    for (const type of ["purchase", "sale", "waste", "adjustment", "transfer_in", "transfer_out"]) {
      expect(isStockMovementType(type)).toBe(true);
      expect(movementTypeLabel(type)).not.toBe(type);
    }
  });

  it("does not invent a label for an unknown type", () => {
    expect(isStockMovementType("mystery")).toBe(false);
    expect(movementTypeLabel("mystery")).toBe("mystery");
  });

  it("reads direction from the signed quantity, not from the cause", () => {
    expect(movementDirection("5")).toBe("in");
    expect(movementDirection(-3)).toBe("out");
    expect(movementDirection("0")).toBe("none");
    expect(movementDirection("not-a-number")).toBe("none");
  });
});
