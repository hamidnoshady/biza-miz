// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { V18Button } from "./v18-ui";

afterEach(cleanup);

it("exposes the native button through buttonRef and clears the ref on unmount", () => {
  const buttonRef: { current: HTMLButtonElement | null } = { current: null };
  const { unmount } = render(<V18Button buttonRef={buttonRef}>قاعدهٔ جدید</V18Button>);
  expect(buttonRef.current).toBe(screen.getByRole("button", { name: "قاعدهٔ جدید" }));
  unmount();
  expect(buttonRef.current).toBeNull();
});
