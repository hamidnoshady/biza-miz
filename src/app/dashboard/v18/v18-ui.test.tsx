// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { V18Button, V18SlideOver } from "./v18-ui";

function NestedPopup({ onDismiss }: { onDismiss: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Radix popovers mark Escape defaultPrevented; date pickers also stop it.
      event.preventDefault();
      onDismiss();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onDismiss]);
  return <button type="button">گزینهٔ داخلی</button>;
}

afterEach(cleanup);

describe("V18SlideOver Escape layering", () => {
  it("lets a nested popover consume the first Escape and closes the drawer on the next", () => {
    const onClose = vi.fn();
    function Harness() {
      const [popup, setPopup] = useState(false);
      return (
        <V18SlideOver open onClose={onClose} title="آزمون لایه‌ها">
          <button type="button" onClick={() => setPopup(true)}>باز کردن فهرست</button>
          {popup ? <NestedPopup onDismiss={() => setPopup(false)} /> : null}
        </V18SlideOver>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "باز کردن فهرست" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "گزینهٔ داخلی" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "گزینهٔ داخلی" })).toBeNull();

    fireEvent.keyDown(screen.getByRole("button", { name: "باز کردن فهرست" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it("exposes the native button through buttonRef and clears the ref on unmount", () => {
  const buttonRef: { current: HTMLButtonElement | null } = { current: null };
  const { unmount } = render(<V18Button buttonRef={buttonRef}>قاعدهٔ جدید</V18Button>);
  expect(buttonRef.current).toBe(screen.getByRole("button", { name: "قاعدهٔ جدید" }));
  unmount();
  expect(buttonRef.current).toBeNull();
});
