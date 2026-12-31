import type { Metadata } from "next";
import { PublicAppointment } from "./public-appointment";

export const metadata: Metadata = {
  title:"درخواست نوبت خدمات", robots:{index:false,follow:false}, referrer:"no-referrer",
};

export default async function BookServicePage({params}: {params:Promise<{token:string}>}) {
  const {token} = await params;
  return <PublicAppointment token={token}/>;
}
