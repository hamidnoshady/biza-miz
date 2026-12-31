"use client";

/**
 * Issue #903 — backup console step-up entry point. The shared implementation
 * lives with the other platform console primitives so #981 update controls can
 * reuse the same SMS/TOTP/password challenge and replay behaviour.
 */
export { PlatformStepUpPanel, useStepUp } from "../../../_components/platform-step-up";
