"use client";

import { ShieldAlert } from "lucide-react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { violationLabel } from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

/**
 * Public request-moderation label: blocked requests in the last 30 days for
 * the account beside it. Quiet inline text, not a pill. Renders nothing at 0;
 * 10 and above read "10+". Server omits the field when the count is 0 or the
 * count read failed, so a missing value simply hides the label.
 */
export function ViolationBadge({
  count,
  className,
}: {
  count?: number | null;
  className?: string;
}) {
  const { t } = useLocaleText();
  const label = violationLabel(count);
  if (!label) return null;
  const title = t("moderation.violations.title");
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium tabular-nums",
        (count ?? 0) >= 3 ? "text-rose-700" : "text-amber-700",
        className,
      )}
      title={title}
      aria-label={`${t("moderation.violations.label", { count: label })} · ${title}`}
    >
      <ShieldAlert aria-hidden="true" className="h-3 w-3 shrink-0" />
      {t("moderation.violations.label", { count: label })}
    </span>
  );
}
