"use client";
import * as React from "react";
import { Alert, Button, Modal, toast } from "@heroui/react";
import { ChevronDown, Info, Loader2, RefreshCw, ShieldAlert, Wallet } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { InPlaceTopup } from "@/components/market/in-place-topup";
import { ApiError, createMarketAccessRequest } from "@/lib/api";
import { readAuthState } from "@/lib/auth";
import { trialDuration } from "@/lib/client-checkout";
import { formatUsdMoney } from "@/lib/market-money";
import { formatWalletUnits, suggestedTopupAmount } from "@/lib/market-wallet-money";
import { validPaidWalletQuoteFunding } from "@/lib/market-wallet-quote";
import {
  clientDisplayName,
  getOnlineListing,
  onlineMarketError,
  onlineRequest,
  type OnlineListing,
  type OnlineQuote,
} from "@/lib/online-client-market";
import { sameLoginContext } from "@/lib/password-auth";
import { useLoginContextKey } from "@/lib/use-login-context";
import { cn } from "@/lib/utils";
import { onlineListingRentable, ROUTER_OPEN_LOGIN_EVENT } from "./host-utils";
import { ClientEgressLine } from "./online-shop";

type AfterTrial = "end" | "continue";
type Pending = { quoteId: string; afterTrial: AfterTrial | null };
type Receipt = { leaseId: string; state?: string };
type CheckoutTarget = { kind: "listing"; listing: OnlineListing } | { kind: "receipt" };
type QuotedOffer = { state: "ready" | "stale"; quote: OnlineQuote; deadline: number };
type Offer = QuotedOffer | { state: "access_required" };
type IsCurrent = () => boolean;

function readPending(key: string): Pending | null {
  try {
    const raw = key ? sessionStorage.getItem(key) : null;
    if (!raw) return null;
    // Earlier builds stored the bare quote id.
    if (!raw.startsWith("{")) return { quoteId: raw, afterTrial: null };
    const value = JSON.parse(raw) as Partial<Pending> | null;
    if (!value || typeof value.quoteId !== "string" || !value.quoteId) return null;
    const choice = value.afterTrial;
    if (choice !== null && choice !== "end" && choice !== "continue") return null;
    return { quoteId: value.quoteId, afterTrial: choice };
  } catch {
    return null;
  }
}

function sameRentalTerms(left: OnlineQuote, right: OnlineQuote) {
  const terms = (quote: OnlineQuote) => [
    quote.terms.cyclePriceMinor,
    quote.terms.selfRental ?? false,
    quote.terms.freeDays,
    quote.terms.freeSecondsRemaining ?? null,
    quote.terms.trialSeconds,
    quote.terms.autoRenew,
    quote.terms.hostLabel ?? null,
    quote.terms.terminationPolicy.version,
    quote.terms.terminationPolicy.rateBps,
  ];
  return JSON.stringify(terms(left)) === JSON.stringify(terms(right));
}

function hasDefiniteRejection(cause: unknown) {
  return cause instanceof ApiError && [400, 403, 404, 409, 410, 422].includes(cause.status);
}

export function useClientCheckout({
  listings,
  authenticated,
  onReceipt,
}: {
  listings: OnlineListing[];
  authenticated: boolean;
  onReceipt: (leaseId: string, state?: string) => void;
}) {
  const { locale, t } = useLocaleText();
  const { session } = useAuth();
  const recoveryKey = session?.user?.id ? "cc-client-order:" + session.user.id : "";
  const loginContext = useLoginContextKey();
  const scope = `${recoveryKey}:${loginContext}`;
  const [stateScope, setStateScope] = React.useState(scope);
  const [target, setTarget] = React.useState<CheckoutTarget | null>(null);
  const [offer, setOffer] = React.useState<Offer | null>(null);
  const [auto, setAuto] = React.useState(false);
  const [afterTrial, setAfterTrial] = React.useState<AfterTrial>("end");
  const [ack, setAck] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [topupOpen, setTopupOpen] = React.useState(false);
  const [topupBusy, setTopupBusy] = React.useState(false);
  const [pending, setPending] = React.useState<Pending | null>(null);
  const flight = React.useRef<symbol | null>(null);
  const quoteRequest = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    setStateScope(scope);
    reset();
    setBusy(false);
    setTopupBusy(false);
    setPending(readPending(recoveryKey));
    return () => {
      flight.current = null;
      quoteRequest.current?.abort();
    };
  }, [recoveryKey, scope]);
  const remember = (value: Pending | null) => {
    setPending(value);
    try {
      if (!recoveryKey) return;
      if (value) sessionStorage.setItem(recoveryKey, JSON.stringify(value));
      else sessionStorage.removeItem(recoveryKey);
    } catch {
      /* In-memory recovery remains available. */
    }
  };
  const selection = target?.kind === "listing" ? target.listing : null;
  const visible = stateScope === scope && authenticated;
  const selected = visible && selection
    ? (listings.find((item) => item.installationId === selection.installationId && item.revision >= selection.revision && item.owned === selection.owned) ?? selection)
    : null;
  const quoted = offer && "quote" in offer ? offer : null;
  const quote = quoted?.quote ?? null;
  const quoteReady = quoted?.state === "ready";
  const accessRequired = offer?.state === "access_required";
  const approvalPending = selected?.buyerBlockReason === "approval_pending";
  const paid = !!quote && quote.terms.cyclePriceMinor > 0;
  const selfRental = quote?.terms.selfRental === true;
  const trialChoice = paid && quote.terms.trialSeconds > 0;
  const trialOnly = trialChoice && afterTrial === "end";
  const funding = quote?.walletFunding ?? undefined;
  const fundingValid = !paid || validPaidWalletQuoteFunding(funding, quote.terms.cyclePriceMinor);
  const shortfall = paid && !trialOnly && fundingValid && funding?.shortfallUnits !== "0";
  const funded = !paid || trialOnly || (fundingValid && funding?.shortfallUnits === "0");

  const reset = () => {
    quoteRequest.current?.abort();
    setTarget(null);
    setOffer(null);
    setAuto(false);
    setAfterTrial("end");
    setAck(false);
    setError("");
    setNotice("");
    setTopupOpen(false);
  };
  async function run(fn: (isCurrent: IsCurrent) => Promise<void>) {
    if (flight.current) return;
    const auth = readAuthState();
    const operation = Symbol();
    flight.current = operation;
    const isCurrent = () => flight.current === operation && sameLoginContext(auth, readAuthState());
    setBusy(true);
    setError("");
    try {
      await fn(isCurrent);
    } catch (cause) {
      if (isCurrent()) {
        if (cause instanceof ApiError && cause.code === "MARKET_ACCESS_REQUIRED") {
          setOffer({ state: "access_required" });
        }
        setError(onlineMarketError(cause, t));
      }
    } finally {
      if (flight.current === operation) {
        if (isCurrent()) setBusy(false);
        flight.current = null;
      }
    }
  }
  async function requote(listing: OnlineListing, renew: boolean, isCurrent: IsCurrent, latest = false) {
    const previous = selection?.installationId === listing.installationId ? quoted : null;
    if (previous) setOffer({ ...previous, state: "stale" });
    setNotice("");
    const auth = readAuthState();
    const request = new AbortController();
    quoteRequest.current?.abort();
    quoteRequest.current = request;
    const current = latest ? await getOnlineListing(listing.installationId, request.signal, auth) : listing;
    if (!isCurrent() || request.signal.aborted) return;
    if (!current || !onlineListingRentable(current)) throw new Error(t("lease.unavailable"));
    const requestedAt = performance.now();
    const next = await onlineRequest<OnlineQuote>(`installations/${encodeURIComponent(current.installationId)}/quote`, "POST", {
      revision: current.revision,
      autoRenew: renew,
    }, request.signal, auth);
    if (!isCurrent() || request.signal.aborted) return;
    const terms = next?.terms;
    const deadline = requestedAt + (next?.expiresInSeconds ?? 120) * 1000;
    if (!next?.id || !terms?.terminationPolicy || !Number.isSafeInteger(next.expiresAt) || !Number.isFinite(deadline) || deadline <= performance.now() ||
      ![terms.cyclePriceMinor, terms.trialSeconds].every((value) => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error(t("lease.quoteUnavailable"));
    }
    setTarget({ kind: "listing", listing: current });
    setOffer({ state: "ready", quote: next, deadline });
    setAuto(next.terms.autoRenew);
    if (previous && !sameRentalTerms(previous.quote, next)) {
      setAck(false);
      setNotice(t("lease.requoted"));
    }
  }
  React.useEffect(() => {
    if (!quoted || !quoteReady || !selected || pending || busy || topupOpen || topupBusy) return;
    const timer = setTimeout(
      () => void run((isCurrent) => requote(selected, auto, isCurrent, true)),
      Math.max(0, quoted.deadline - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [quoted, quoteReady, selected, pending, busy, topupOpen, topupBusy, auto]);

  function open(listing: OnlineListing) {
    if (!authenticated) {
      window.dispatchEvent(new Event(ROUTER_OPEN_LOGIN_EVENT));
      return;
    }
    if (flight.current) return;
    reset();
    const outstanding = (visible ? pending : null) ?? readPending(recoveryKey);
    if (outstanding) {
      setPending(outstanding);
      setTarget({ kind: "receipt" });
      return;
    }
    setTarget({ kind: "listing", listing });
    if (listing.buyerAction === "request_access") {
      setOffer({ state: "access_required" });
      return;
    }
    void run((isCurrent) => requote(listing, false, isCurrent));
  }
  function receipt({ leaseId, state }: Receipt) {
    remember(null);
    reset();
    onReceipt(leaseId, state);
  }
  async function commit(quoteId: string, choice: AfterTrial | null) {
    const result = await onlineRequest<Receipt>(`quotes/${encodeURIComponent(quoteId)}/commit`, "POST", {
      acknowledged: true,
      ...(choice ? { afterTrial: choice } : {}),
    }, undefined, readAuthState());
    if (!result?.leaseId) throw new Error(t("lease.receipt"));
    return result;
  }
  async function confirm(isCurrent: IsCurrent) {
    if (!selected || !quoted || !quoteReady || pending || !funded || (!selfRental && !ack)) return;
    if (quoted.deadline <= performance.now()) {
      await requote(selected, auto, isCurrent, true);
      return;
    }
    const choice = trialChoice ? afterTrial : null;
    remember({ quoteId: quoted.quote.id, afterTrial: choice });
    try {
      const order = await commit(quoted.quote.id, choice);
      if (isCurrent()) receipt(order);
    } catch (cause) {
      if (!isCurrent()) return;
      if (!hasDefiniteRejection(cause)) throw cause;
      remember(null);
      if (cause instanceof ApiError && cause.status === 409 && !cause.code?.startsWith("CLIENT_TRIAL")) {
        setAck(false);
        await requote(selected, auto, isCurrent, true);
        if (isCurrent()) setNotice(t("lease.requoted"));
        return;
      }
      throw cause;
    }
  }
  function retryPending() {
    if (!pending) return;
    void run(async (isCurrent) => {
      try {
        const order = await commit(pending.quoteId, pending.afterTrial);
        if (isCurrent()) receipt(order);
      } catch (cause) {
        if (isCurrent() && hasDefiniteRejection(cause)) {
          remember(null);
          setAck(false);
          if (quoted) setOffer({ ...quoted, state: "stale" });
        }
        throw cause;
      }
    });
  }

  const price = paid ? formatUsdMoney(quote.terms.cyclePriceMinor, locale) : t("online.free");
  const trialLength = quote ? trialDuration(quote.terms.trialSeconds, locale) : "";
  const freeLength = quote?.terms.freeSecondsRemaining != null
    ? trialDuration(quote.terms.freeSecondsRemaining, locale)
    : null;
  const timeline = !quote
    ? []
    : selfRental
      ? [t("clientMarket.checkout.timeline.self")]
      : !paid
        ? [
            quote.terms.freeDays
              ? freeLength
                ? t("clientMarket.checkout.timeline.freeLimit", { duration: freeLength })
                : t("clientMarket.checkout.timeline.freeLimitUnknown")
              : t("clientMarket.checkout.timeline.freeOngoing"),
          ]
        : trialOnly
          ? [
              t("clientMarket.checkout.timeline.trialStart", { duration: trialLength }),
              t("clientMarket.checkout.timeline.trialOnlyEnd"),
            ]
          : trialChoice
            ? [
                t("clientMarket.checkout.timeline.trialStart", { duration: trialLength }),
                t("clientMarket.checkout.timeline.trialThenCharge", { price }),
                t(auto ? "clientMarket.checkout.timeline.renewOn" : "clientMarket.checkout.timeline.renewOff"),
              ]
            : [
                t("clientMarket.checkout.timeline.chargeAtActivation", { price }),
                t(auto ? "clientMarket.checkout.timeline.renewOn" : "clientMarket.checkout.timeline.renewOff"),
              ];
  const confirmLabel = !paid
    ? t("clientMarket.shop.confirmFree")
    : trialOnly ? t("clientMarket.checkout.startTrial") : t("online.confirm");
  const isOpen = visible && !!target;
  const locked = busy || topupBusy;

  const dialog = (
    <Modal.Backdrop isOpen={isOpen} isDismissable={!busy && !topupBusy} onOpenChange={(next) => !next && !busy && !topupBusy && reset()}>
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog className="light flex h-dvh w-full max-w-none flex-col overflow-hidden rounded-none bg-card text-card-foreground sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[32rem] sm:rounded-2xl">
          <Modal.CloseTrigger isDisabled={busy || topupBusy} />
          <Modal.Header className="grid shrink-0 gap-1.5">
            <Modal.Heading className="flex items-center gap-2 break-all pr-8">
              {topupOpen ? <Wallet className="size-5 shrink-0 text-muted-foreground" aria-hidden /> : null}
              {selected ? clientDisplayName(selected) : t("lease.receiptTitle")}
            </Modal.Heading>
            {selected ? <ClientEgressLine listing={selected} /> : null}
          </Modal.Header>
          <Modal.Body className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain text-sm">
            {busy && (!quoteReady || pending) ? (
              <p role="status" className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                {t("common.loading")}
              </p>
            ) : null}
            {pending ? (
              !busy ? <Alert status="warning">{t("lease.receipt")}</Alert> : null
            ) : topupOpen && quoteReady && funding && selected && fundingValid ? (
              <InPlaceTopup
                active
                purpose={t("marketWallet.shortfall", { amount: formatWalletUnits(funding.shortfallUnits, "$", locale) })}
                requiredUnits={(BigInt(funding.requiredUnits) + BigInt(funding.committedUnits)).toString()}
                suggestedAmount={suggestedTopupAmount(funding.shortfallUnits)}
                idPrefix="client-rent-topup"
                onBusyChange={setTopupBusy}
                onFunded={() =>
                  void run(async (isCurrent) => {
                    setTopupOpen(false);
                    await requote(selected, auto, isCurrent, true);
                  })
                }
              />
            ) : quote && quoteReady && selected ? (
              <>
                <section className="grid gap-1.5 rounded-xl border border-border bg-muted/40 px-4 py-3">
                  <div className="flex min-w-0 items-baseline justify-between gap-3">
                    <strong className="text-2xl font-semibold tabular-nums tracking-tight">
                      {selfRental ? t("clientMarket.shop.selfFree") : price}
                    </strong>
                    {paid || !quote.terms.freeDays ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t(paid ? "clientMarket.shop.monthly" : "clientMarket.shop.ongoing")}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t(!paid || trialOnly ? "clientMarket.checkout.dueNone" : trialChoice ? "clientMarket.checkout.dueAfterTrial" : "clientMarket.shop.priceAtActivation")}
                  </p>
                </section>

                {trialChoice ? (
                  <fieldset className="grid gap-2" disabled={locked}>
                    <legend className="mb-2 text-xs font-medium text-muted-foreground">{t("clientMarket.checkout.mode")}</legend>
                    <div className="grid grid-cols-2 gap-2">
                      {([
                        ["end", t("clientMarket.checkout.trialOnly"), t("clientMarket.checkout.trialOnlyHint", { duration: trialLength })],
                        ["continue", t("clientMarket.checkout.continue"), t("clientMarket.checkout.continueHint", { price })],
                      ] as const).map(([value, label, hint]) => (
                        <label
                          key={value}
                          className={cn(
                            "grid min-h-11 cursor-pointer content-start gap-0.5 rounded-lg border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring",
                            afterTrial === value ? "border-sky-300 bg-sky-50" : "border-input hover:border-slate-400",
                            locked && "cursor-not-allowed opacity-60",
                          )}
                        >
                          <input
                            type="radio"
                            name="client-rent-after-trial"
                            value={value}
                            className="sr-only"
                            checked={afterTrial === value}
                            onChange={() => {
                              setAfterTrial(value);
                              setNotice("");
                              if (value === "end" && auto) {
                                setAuto(false);
                                void run((isCurrent) => requote(selected, false, isCurrent));
                              }
                            }}
                          />
                          <span className={cn("text-sm font-semibold", afterTrial === value && "text-accent")}>{label}</span>
                          <span className="text-xs leading-5 text-muted-foreground">{hint}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ) : null}

                <ol className="grid gap-2" aria-label={t("clientMarket.checkout.timeline")}>
                  {timeline.map((line, index) => (
                    <li key={line} className="flex min-w-0 items-start gap-2.5 leading-5">
                      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", index === 0 ? "bg-accent" : "bg-border")} aria-hidden />
                      <span className="min-w-0">{line}</span>
                    </li>
                  ))}
                </ol>

                {paid && !trialOnly ? (
                  <label className={cn("flex min-h-11 items-center justify-between gap-3 rounded-lg border border-input px-3 py-2.5", locked ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
                    <span className="min-w-0">
                      <strong className="block font-medium">{t("online.renew")}</strong>
                      <span className="block truncate text-xs text-muted-foreground">{t("marketWallet.autoRenewAtDue")}</span>
                    </span>
                    <span className="relative shrink-0">
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={auto}
                        disabled={locked}
                        onChange={(event) => {
                          const renew = event.target.checked;
                          setAuto(renew);
                          void run((isCurrent) => requote(selected, renew, isCurrent));
                        }}
                      />
                      <span className="block h-6 w-11 rounded-full bg-slate-300 transition-colors after:absolute after:left-1 after:top-1 after:size-4 after:rounded-full after:bg-white after:content-[''] after:transition-transform peer-checked:bg-sky-200 peer-checked:after:translate-x-5 peer-checked:after:bg-sky-900 peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring" aria-hidden />
                    </span>
                  </label>
                ) : null}

                {paid && !trialOnly && fundingValid && funding ? (
                  <p className={cn("text-xs leading-5 tabular-nums", shortfall ? "font-medium text-destructive" : "text-muted-foreground")} aria-live="polite">
                    {shortfall
                      ? t("clientMarket.checkout.fundingShort", { balance: formatWalletUnits(funding.availableUnits, "$", locale), missing: formatWalletUnits(funding.shortfallUnits, "$", locale) })
                      : t("clientMarket.checkout.fundingOk", { balance: formatWalletUnits(funding.availableUnits, "$", locale) })}
                  </p>
                ) : null}
                {paid && !trialOnly && !fundingValid ? <p role="alert" className="text-destructive">{t("marketWallet.shortcutUnavailable")}</p> : null}

                {selfRental ? (
                  <p className="text-muted-foreground">{t("clientMarket.shop.selfNote")}</p>
                ) : (
                  <label className="flex items-start gap-2.5 rounded-xl bg-amber-50 px-3 py-2.5 leading-5 text-amber-950">
                    <input
                      className="mt-0.5 size-4 shrink-0 accent-[rgb(var(--router-primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      type="checkbox"
                      checked={ack}
                      disabled={locked}
                      onChange={(event) => setAck(event.target.checked)}
                    />
                    <span className="flex gap-1.5">
                      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
                      {t("clientMarket.shop.rootConsent")}
                    </span>
                  </label>
                )}

                {notice ? <Alert status="accent">{notice}</Alert> : null}

                {paid ? (
                  <details className="group rounded-xl bg-muted/40 px-3">
                    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                      <span className="flex items-center gap-2">
                        <Info className="size-4 shrink-0" aria-hidden />
                        {t("clientMarket.shop.billingDetails")}
                      </span>
                      <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
                    </summary>
                    <div className="grid gap-3 pb-3 pt-1 text-xs leading-5 text-muted-foreground">
                      <p>{t("clientMarket.checkout.billingRule")}</p>
                      <p>{t("clientTermination.quote", { rate: quote.terms.terminationPolicy.rateBps / 100 })}</p>
                      {fundingValid && funding ? (
                        <dl className="grid gap-1.5 tabular-nums">
                          <div className="flex justify-between gap-3">
                            <dt>{t("clientMarket.shop.firstPeriod")}</dt>
                            <dd>{formatWalletUnits(funding.requiredUnits, "$", locale)}</dd>
                          </div>
                          <div className="flex justify-between gap-3">
                            <dt>{t("marketWallet.available")}</dt>
                            <dd>{formatWalletUnits(funding.availableUnits, "$", locale)}</dd>
                          </div>
                          {funding.committedUnits !== "0" ? (
                            <div className="flex justify-between gap-3">
                              <dt>{t("clientMarket.shop.otherPayments")}</dt>
                              <dd>{formatWalletUnits(funding.committedUnits, "$", locale)}</dd>
                            </div>
                          ) : null}
                          {!trialOnly && funding.shortfallUnits !== "0" ? (
                            <div className="flex justify-between gap-3 font-semibold text-foreground">
                              <dt>{t("clientMarket.shop.balanceGap")}</dt>
                              <dd>{formatWalletUnits(funding.shortfallUnits, "$", locale)}</dd>
                            </div>
                          ) : null}
                        </dl>
                      ) : null}
                    </div>
                  </details>
                ) : null}
              </>
            ) : accessRequired && !error ? (
              <Alert status="warning">{t(approvalPending ? "marketApproval.requestedHint" : "clientMarket.shop.accessRequired")}</Alert>
            ) : offer?.state === "stale" && !busy ? (
              <Alert status="warning">{t("lease.quoteStale")}</Alert>
            ) : null}
            {error ? <Alert status="danger">{error}</Alert> : null}
          </Modal.Body>
          <Modal.Footer className="shrink-0 flex-wrap justify-between gap-2 border-t border-border pt-3">
            {topupOpen ? (
              <Button className="min-h-11" variant="ghost" isDisabled={topupBusy} onPress={() => setTopupOpen(false)}>
                {t("clientMarket.shop.backToQuote")}
              </Button>
            ) : (
              <>
                <Button className="min-h-11" variant="ghost" isDisabled={busy || topupBusy} onPress={reset}>
                  {t("common.cancel")}
                </Button>
                {pending ? (
                  <Button className="min-h-11" variant="primary" isDisabled={busy} onPress={retryPending}>
                    {t("common.retry")}
                  </Button>
                ) : accessRequired && selected && !approvalPending ? (
                  <Button
                    className="min-h-11"
                    variant="primary"
                    isDisabled={busy}
                    onPress={() =>
                      void run(async (isCurrent) => {
                        await createMarketAccessRequest({ targetKind: "client_host", targetId: selected.installationId });
                        if (!isCurrent()) return;
                        toast.success(t("marketApproval.requested"));
                        reset();
                      })
                    }
                  >
                    {t("marketApproval.apply")}
                  </Button>
                ) : selected && (!quoteReady || (paid && !trialOnly && !fundingValid)) ? (
                  <Button className="min-h-11" variant="primary" isDisabled={busy} onPress={() => void run((isCurrent) => requote(selected, auto, isCurrent, true))}>
                    <RefreshCw className="size-4" aria-hidden />
                    {t("online.quote")}
                  </Button>
                ) : shortfall && funding ? (
                  <Button className="min-h-11" variant="primary" isDisabled={busy || topupBusy} onPress={() => setTopupOpen(true)}>
                    <Wallet className="size-4" aria-hidden />
                    {t("clientMarket.shop.topup")}
                  </Button>
                ) : selected ? (
                  <Button
                    className="min-h-11"
                    variant="primary"
                    isDisabled={busy || topupBusy || (!selfRental && !ack)}
                    onPress={() => void run(confirm)}
                  >
                    {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                    {confirmLabel}
                  </Button>
                ) : null}
              </>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );

  const pendingBanner =
    visible && pending && !target ? (
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <span className="min-w-0 flex-1">{t("lease.receipt")}</span>
        <Button size="sm" variant="outline" isDisabled={busy} onPress={retryPending}>
          {t("common.retry")}
        </Button>
        {error ? <span role="alert" className="w-full text-xs text-destructive">{error}</span> : null}
      </div>
    ) : null;

  return { open, dialog, pendingBanner, busy: busy && visible && !!target };
}
