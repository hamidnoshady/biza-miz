// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/jalali-date-picker", () => ({
  JalaliDatePicker: ({
    value,
    onChange,
    disabled,
  }: {
    value: string;
    onChange: (iso: string) => void;
    disabled?: boolean;
  }) => (
    <input
      data-testid="jalali-date-picker"
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

import type { ContractDocumentContent } from "@/lib/contracts/blocks";
import type { ContractDocumentView } from "@/lib/contracts/view";
import { ContractDocumentEditor } from "./document-editor";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

const content: ContractDocumentContent = {
  version: 1,
  title: "قرارداد نمونه",
  headerText: "",
  footerText: "",
  blocks: [
    {
      id: "b1",
      type: "schedule",
      caption: "اقساط قرارداد",
      startDate: "",
      intervalMonths: 1,
      count: 12,
      amountText: "",
    },
  ],
  fields: [],
};

const view: ContractDocumentView = {
  contract: {
    id: "c1",
    projectId: null,
    projectName: null,
    partyId: null,
    partyName: null,
    title: "قرارداد نمونه",
    contractType: "services",
    valueRial: null,
    startDate: null,
    endDate: null,
    status: "draft",
  },
  document: {
    id: "d1",
    contractId: "c1",
    templateId: null,
    content,
    revision: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  },
  template: null,
  values: {},
  resolved: [],
  issues: [],
  structuralIssues: [],
  slots: [],
  versions: [],
  capabilities: {
    canEdit: true,
    canFreeze: false,
    draftMatchesSentVersion: true,
    liveEnvelopeStatus: null,
  },
};

describe("contract document dates", () => {
  it("uses the Jalali picker for the first instalment and autosaves ISO", async () => {
    const writes: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const target = String(url);
        if (init?.method === "PUT") {
          writes.push({ url: target, body: String(init.body ?? "") });
          return reply({ document: { revision: 2 } });
        }
        return reply({ templates: [] });
      }),
    );
    const user = userEvent.setup();
    render(
      <ContractDocumentEditor
        view={view}
        canEdit
        onSaved={() => {}}
        onGoToSigning={() => {}}
      />,
    );

    await user.click(
      await screen.findByRole("button", {
        name: /برنامهٔ پرداخت تکرارشونده: اقساط قرارداد/,
      }),
    );

    expect(screen.getByTestId("jalali-date-picker")).toBeTruthy();
    expect(document.querySelector('input[type="date"]')).toBeNull();

    fireEvent.change(screen.getByLabelText(/تاریخ اولین قسط/), {
      target: { value: "2026-12-01" },
    });

    await waitFor(() => expect(writes).toHaveLength(1), { timeout: 4000 });
    const body = JSON.parse(writes[0].body) as {
      revision: number;
      content: ContractDocumentContent;
    };
    expect(writes[0].url).toBe("/api/workspace/contracts/c1/document");
    expect(body.revision).toBe(1);
    expect(body.content.blocks[0]).toMatchObject({
      type: "schedule",
      startDate: "2026-12-01",
    });
  });
});
