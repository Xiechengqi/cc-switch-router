import { Suspense } from "react";
import { PageSkeleton } from "@/components/common/page-skeleton";
import { GatewayPage } from "@/components/dashboard/gateway-page";

export default function Page() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <GatewayPage />
    </Suspense>
  );
}
