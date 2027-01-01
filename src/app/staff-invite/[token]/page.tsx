import { StaffInvite } from "./staff-invite";

export const metadata = {
  title: "دعوت به همکاری",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Issue #1581 — public phone-first staff invitation landing page. */
export default async function StaffInvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <StaffInvite token={token} />;
}
