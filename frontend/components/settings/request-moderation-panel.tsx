"use client";

import { Card } from "@heroui/react";
import * as React from "react";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { choiceTabClass } from "@/components/settings/agent-detection-shared";
import { RequestModerationCategories } from "@/components/settings/request-moderation-categories";
import { RequestModerationEvents } from "@/components/settings/request-moderation-events";
import { RequestModerationRules } from "@/components/settings/request-moderation-rules";
import { RequestModerationSamples } from "@/components/settings/request-moderation-samples";

const VIEWS = ["events", "rules", "samples", "categories"] as const;
type View = (typeof VIEWS)[number];

function readView(): View {
  if (typeof window === "undefined") return "events";
  const requested = new URLSearchParams(window.location.search).get("view");
  return VIEWS.find((view) => view === requested) ?? "events";
}

/**
 * 运维 → 请求拦截. One card, four views. The view sits in `?view=` so a link
 * (for example from a Share's event list) can open it directly.
 */
export function RequestModerationPanel() {
  const { t } = useLocaleText();
  const [view, setView] = React.useState<View>("events");
  const baseId = React.useId();

  React.useEffect(() => {
    const read = () => setView(readView());
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);

  function select(next: View) {
    if (next === view) return;
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    window.history.replaceState(window.history.state, "", url);
    setView(next);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const index = VIEWS.indexOf(view);
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % VIEWS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + VIEWS.length) % VIEWS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = VIEWS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    select(VIEWS[next]);
    document.getElementById(`${baseId}-tab-${VIEWS[next]}`)?.focus();
  }

  return (
    <Card className="rounded-lg">
      <Card.Header className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="flex min-w-0 items-center gap-1">
          <Card.Title>{t("operations.requestModeration.title")}</Card.Title>
          <InfoHint>{t("operations.requestModeration.description")}</InfoHint>
        </div>
      </Card.Header>
      <Card.Content className="grid min-w-0 gap-5">
        <div
          role="tablist"
          aria-label={t("operations.requestModeration.views")}
          className="-m-1 flex min-w-0 items-center gap-1 overflow-x-auto p-1"
          onKeyDown={onKeyDown}
        >
          {VIEWS.map((item) => (
            <button
              key={item}
              id={`${baseId}-tab-${item}`}
              type="button"
              role="tab"
              aria-selected={view === item}
              aria-controls={`${baseId}-panel`}
              tabIndex={view === item ? 0 : -1}
              onClick={() => select(item)}
              className={choiceTabClass(view === item)}
            >
              {t(`operations.requestModeration.view.${item}`)}
            </button>
          ))}
        </div>
        <div id={`${baseId}-panel`} role="tabpanel" aria-labelledby={`${baseId}-tab-${view}`} className="min-w-0">
          {view === "events" ? <RequestModerationEvents /> : null}
          {view === "rules" ? <RequestModerationRules /> : null}
          {view === "samples" ? <RequestModerationSamples /> : null}
          {view === "categories" ? <RequestModerationCategories /> : null}
        </div>
      </Card.Content>
    </Card>
  );
}
