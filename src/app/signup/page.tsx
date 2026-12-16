import {
  DEFAULT_SIGNUP_MAINTENANCE_MESSAGE,
  loadSignupGate,
} from "@/lib/iam/signup-controls";
import { SignupForm, type SignupGateState } from "./signup-form";

// The signup gate is runtime control-plane state (issue #1388); the page must
// be rendered per request so a maintenance pause is shown before any submit.
export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const gate = await loadSignupGate();
  const initialGate: SignupGateState = {
    enabled: gate.enabled,
    reason: gate.reason,
    maintenanceMessage:
      gate.reason === "maintenance"
        ? (gate.controls?.maintenanceMessage ?? DEFAULT_SIGNUP_MAINTENANCE_MESSAGE)
        : null,
  };
  return <SignupForm initialGate={initialGate} />;
}
