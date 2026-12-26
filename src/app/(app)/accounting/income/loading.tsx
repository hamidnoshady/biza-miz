import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";

export default function IncomeLoading() {
  return (
    <div className="v18-page-content" dir="rtl" role="status" aria-busy="true" aria-label="در حال بارگیری درآمدها">
      <V18Skeleton style={{ height: 64 }} />
      <V18Skeleton style={{ height: 122 }} />
      <V18Skeleton style={{ height: 260 }} />
    </div>
  );
}
