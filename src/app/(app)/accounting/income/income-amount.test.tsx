import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { IncomeAmount, IncomeAmountValue } from "./income-amount";

describe("IncomeAmount RTL isolation", () => {
  it("isolates a negative Toman amount LTR and keeps the unit separate", () => {
    const html = renderToStaticMarkup(<IncomeAmount rial="-1250000" unit="toman" />);
    expect(html).toBe('<bdi dir="ltr">-۱۲۵٬۰۰۰</bdi> <span>تومان</span>');
  });

  it("keeps a negative Rial amount exact in the KPI value slot", () => {
    const html = renderToStaticMarkup(<IncomeAmountValue rial="-2500000" unit="rial" />);
    expect(html).toBe('<bdi dir="ltr">-۲٬۵۰۰٬۰۰۰</bdi>');
  });

  it("does not alter positive amounts", () => {
    const html = renderToStaticMarkup(<IncomeAmount rial="5000000" unit="rial" />);
    expect(html).toBe('<bdi dir="ltr">۵٬۰۰۰٬۰۰۰</bdi> <span>ریال</span>');
  });
});
