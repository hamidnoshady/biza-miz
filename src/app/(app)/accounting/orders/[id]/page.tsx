import { redirect } from "next/navigation";

/**
 * The order detail is the V19 left-edge drawer over the queue now, not a
 * screen of its own. This route stays as the address that links made before
 * the change — and links pasted between staff — still resolve to, so it hands
 * off to the queue with that order already open.
 */
export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/accounting/orders?order=${encodeURIComponent(id)}`);
}
