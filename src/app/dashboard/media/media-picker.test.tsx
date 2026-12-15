/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaImageField, MediaPickerDialog } from "./media-picker";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MediaPickerDialog & MediaImageField", () => {
  it("requests server-side excludeMime filtering, supports multi-select gallery confirmation, and closes on Escape", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/media?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            assets: [
              {
                id: "img-1",
                folderId: null,
                kind: "image",
                fileName: "cover-1.png",
                mimeType: "image/png",
                byteSize: 1200,
                category: null,
                tags: [],
                aiStatus: "none",
                aiLabels: {},
                variant: "original",
                sourceAssetId: null,
                source: "upload",
                createdByAi: false,
                conversationId: null,
                projectId: null,
                deletedAt: null,
                createdAt: "2026-10-01T00:00:00.000Z",
              },
              {
                id: "img-2",
                folderId: null,
                kind: "image",
                fileName: "gallery-2.png",
                mimeType: "image/png",
                byteSize: 1400,
                category: null,
                tags: [],
                aiStatus: "none",
                aiLabels: {},
                variant: "original",
                sourceAssetId: null,
                source: "upload",
                createdByAi: false,
                conversationId: null,
                projectId: null,
                deletedAt: null,
                createdAt: "2026-10-01T00:00:00.000Z",
              },
            ],
            total: 2,
            storage: { ready: true, enhancePriceRial: 0 },
          }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onClose = vi.fn();
    const onPickMultiple = vi.fn();

    render(
      <MediaPickerDialog
        title="انتخاب چند تصویر از کتابخانه"
        multiple
        onPickMultiple={onPickMultiple}
        onClose={onClose}
      />,
    );

    const dialog = await screen.findByRole("dialog", { name: "انتخاب چند تصویر از کتابخانه" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await screen.findByText("cover-1.png");

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("excludeMime=image%2Fsvg%2Bxml"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    fireEvent.click(screen.getByTitle("cover-1.png"));
    fireEvent.click(screen.getByTitle("gallery-2.png"));
    fireEvent.click(screen.getByRole("button", { name: "تأیید انتخاب (۲)" }));

    expect(onPickMultiple).toHaveBeenCalledWith([
      { id: "img-1", fileName: "cover-1.png" },
      { id: "img-2", fileName: "gallery-2.png" },
    ]);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("loads a foldered asset directly via GET /api/media/:id when editing from MediaImageField", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/media/foldered-asset-1") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            asset: {
              id: "foldered-asset-1",
              folderId: "folder-abc",
              kind: "image",
              fileName: "folder-hero.png",
              mimeType: "image/png",
              byteSize: 2048,
              category: "محصولات",
              tags: ["ویژه"],
              aiStatus: "none",
              aiLabels: {},
              variant: "original",
              sourceAssetId: null,
              source: "upload",
              createdByAi: false,
              conversationId: null,
              projectId: null,
              deletedAt: null,
              createdAt: "2026-10-01T00:00:00.000Z",
            },
            enhancePriceRial: 5000,
          }),
        };
      }
      if (url === "/api/media/foldered-asset-1/usage") {
        return { ok: true, status: 200, json: async () => ({ usage: { menuItems: [], inventoryItems: [], expenses: [], purchases: [] } }) };
      }
      if (url === "/api/media/foldered-asset-1/collections") {
        return { ok: true, status: 200, json: async () => ({ collections: [] }) };
      }
      if (url === "/api/media/foldered-asset-1/wordpress") {
        return { ok: true, status: 200, json: async () => ({ connections: [] }) };
      }
      if (url === "/api/media/foldered-asset-1/lineage") {
        return { ok: true, status: 200, json: async () => ({ lineage: { ancestors: [], descendants: [] } }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MediaImageField
        label="تصویر اصلی محصول"
        value="foldered-asset-1"
        onChange={() => {}}
        allowEdit
      />,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ویرایش / هوش مصنوعی" }));
    await screen.findByRole("dialog", { name: "folder-hero.png" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/media/foldered-asset-1",
      expect.objectContaining({ headers: { "Content-Type": "application/json" } }),
    );
  });

  it("shows the failure stage, support reference and live status for a failed picker upload", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/media?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ assets: [], total: 0, storage: { ready: true, enhancePriceRial: 0 } }),
        };
      }
      if (url === "/api/media" && init?.method === "POST") {
        return {
          ok: false,
          status: 502,
          json: async () => ({
            error: "storage_access_denied",
            message: "سرویس ذخیره‌سازی اجازهٔ این عملیات را نداد.",
            stage: "s3_upload",
            reference: "pick-ref-1",
            retryable: false,
          }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MediaPickerDialog title="انتخاب تصویر" allowEdit={false} onPick={() => {}} onClose={() => {}} />);
    await screen.findByText("تصویری در کتابخانه نیست؛ با «بارگذاری تصویر» اولین تصویر را اضافه کنید.");

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      await userEvent.upload(input, new File(["x"], "bad.png", { type: "image/png" }));
    });

    const live = await screen.findByRole("status", { name: "وضعیت بارگذاری فایل‌ها" });
    expect(live.textContent).toContain("pick-ref-1");
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(screen.getByText(/مرحله: بارگذاری ابری/)).toBeTruthy();
  });

  it("reports a missing asset when opening the editor instead of synthesizing a fake media row", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/media/deleted-asset") {
        return { ok: false, status: 404, json: async () => ({ error: "asset_not_found" }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MediaImageField label="تصویر اصلی محصول" value="deleted-asset" onChange={() => {}} allowEdit />,
    );
    fireEvent.click(screen.getByRole("button", { name: "ویرایش / هوش مصنوعی" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "فایل انتخاب‌شده در کتابخانهٔ رسانه یافت نشد یا حذف شده است.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renders an accessible unavailable placeholder when a stored thumbnail fails to load", async () => {
    render(<MediaImageField label="تصویر اصلی محصول" value="missing-thumb" onChange={() => {}} />);
    const image = document.querySelector("img") as HTMLImageElement;
    expect(image).toBeTruthy();
    fireEvent.error(image);
    expect(await screen.findByRole("img", { name: "تصویر در دسترس نیست" })).toBeTruthy();
  });
});
