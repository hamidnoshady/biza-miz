import { describe, expect, it } from "vitest";
import {
  integerRialText,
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

describe("integerRialText", () => {
  it("keeps integer Rial text and rejects non-numeric values", () => {
    expect(integerRialText("1000")).toBe("1000");
    expect(integerRialText("-25")).toBe("-25");
    expect(integerRialText(null)).toBeNull();
    expect(integerRialText("")).toBeNull();
    expect(integerRialText("NaN")).toBeNull();
    expect(integerRialText("1e3")).toBeNull();
  });

  it("rounds the numeric(24,9) fractional tail instead of passing it to the money formatter", () => {
    expect(integerRialText("1000.000000000")).toBe("1000");
    expect(integerRialText("1000.499999999")).toBe("1000");
    expect(integerRialText("1000.500000000")).toBe("1001");
    expect(integerRialText("-12.500000000")).toBe("-13");
    expect(integerRialText("0.000000000")).toBe("0");
  });
});
