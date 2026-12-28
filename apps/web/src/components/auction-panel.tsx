import { useEffect, useRef, useState } from "react";
import { differenceInSeconds } from "date-fns";
import { useForm } from "@tanstack/react-form";
import {
  CircleDollarSign,
  Clock3,
  Gavel,
  LoaderCircle,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserPlus,
  XCircle,
} from "lucide-react";
import type { AuctionView } from "cloudflare-live-auction/model";
import { currency, currencyDecimals } from "#/lib/format";

interface AuctionPanelProps {
  auction: AuctionView | null;
  roomAuctionId?: string;
  bidderLabel: string;
  hasSellerToken: boolean;
  hasBidderToken: boolean;
  hasCredentials: boolean;
  launchingDemo: boolean;
  joiningDemo: boolean;
  pendingAction: string | null;
  bidReceipt: string;
  onRetryBid?: () => void;
  additionalBidderUrl?: string;
  onBid: (amountCents: number) => Promise<void>;
  onCreate: () => Promise<void>;
  onCommand: (action: "start" | "close" | "cancel") => Promise<void>;
  onJoinDemo: () => void;
  onLaunchDemo: () => Promise<boolean>;
  onOpenSetup: () => void;
  showJoinDemo: boolean;
}

function secondsLeft(endsAt: number | null | undefined): number {
  return endsAt
    ? Math.max(0, differenceInSeconds(endsAt, Date.now(), { roundingMethod: "ceil" }))
    : 0;
}

function useRemainingSeconds(endsAt: number | null | undefined): number {
  const [remaining, setRemaining] = useState(() => secondsLeft(endsAt));

  useEffect(() => {
    const update = () => setRemaining(secondsLeft(endsAt));

    update();
    const interval = window.setInterval(update, 250);

    return () => window.clearInterval(interval);
  }, [endsAt]);

  return remaining;
}

interface CountdownRingProps {
  seconds: number;
  total: number;
}

function CountdownRing({ seconds, total }: CountdownRingProps) {
  const progress = total > 0 ? Math.min(1, seconds / total) : 0;
  const circumference = 2 * Math.PI * 48;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;

  return (
    <div className={`countdown-ring ${seconds <= 10 ? "is-urgent" : ""}`}>
      <svg viewBox="0 0 112 112" aria-hidden="true">
        <circle className="ring-track" cx="56" cy="56" r="48" />
        <circle
          className="ring-progress"
          cx="56"
          cy="56"
          r="48"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - progress)}
        />
      </svg>
      <time>{`${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`}</time>
    </div>
  );
}

function emptyAction(props: AuctionPanelProps) {
  if (props.hasCredentials) {
    return {
      icon: Gavel,
      title: "No auction loaded",
      description: "Create the vintage-camera demo lot in this room.",
      label: "Create demo lot",
      pending: props.pendingAction === "create",
      disabled: !props.hasSellerToken || Boolean(props.pendingAction),
      run: () => {
        props.onCreate().catch(globalThis.reportError);
      },
    };
  }

  if (props.showJoinDemo) {
    return {
      icon: UserPlus,
      title: "Join this live auction",
      description:
        "Get a distinct guest identity for this auction and start bidding. No token setup needed.",
      label: props.joiningDemo ? "Joining auction…" : "Join as a new bidder",
      pending: props.joiningDemo,
      disabled: props.joiningDemo,
      run: props.onJoinDemo,
    };
  }

  if (props.roomAuctionId) {
    return {
      icon: Sparkles,
      title: "Connect to this auction",
      description: "Sign in to access a hosted lot or open room setup to select a room.",
      label: "Room settings",
      pending: false,
      disabled: false,
      run: props.onOpenSetup,
    };
  }

  return {
    icon: Sparkles,
    title: "Start a live demo",
    description:
      "We’ll create a private test room, start the camera lot, and connect live updates. No tokens or terminal needed.",
    label: props.launchingDemo ? "Starting your room…" : "Launch instant demo",
    pending: props.launchingDemo,
    disabled: props.launchingDemo,
    run: () => {
      props.onLaunchDemo().catch(globalThis.reportError);
    },
  };
}

function EmptyAuctionPanel(props: AuctionPanelProps) {
  const action = emptyAction(props);
  const Icon = action.icon;
  const showIcon = props.hasCredentials || props.showJoinDemo || !props.roomAuctionId;

  return (
    <aside className="auction-panel empty-auction" aria-label="Auction controls">
      <div className="empty-auction-mark">
        <Icon size={34} />
      </div>
      <h1>{action.title}</h1>
      <p>{action.description}</p>
      <button
        className="primary-button"
        type="button"
        disabled={action.disabled}
        onClick={action.run}
      >
        {action.pending ? (
          <LoaderCircle className="spin" size={19} />
        ) : (
          showIcon && <Icon size={19} />
        )}
        {action.label}
      </button>
      {(!props.roomAuctionId || props.showJoinDemo) && (
        <span className="demo-note">Short-lived identity · expires in 15 minutes</span>
      )}
      {!props.hasCredentials && (
        <button className="text-button" type="button" onClick={props.onOpenSetup}>
          Advanced setup
        </button>
      )}
    </aside>
  );
}

export function AuctionPanel(props: AuctionPanelProps) {
  return props.auction ? (
    <LoadedAuctionPanel {...props} auction={props.auction} />
  ) : (
    <EmptyAuctionPanel {...props} />
  );
}

interface LoadedAuctionPanelProps extends AuctionPanelProps {
  auction: AuctionView;
}

function LoadedAuctionPanel({
  auction,
  bidderLabel,
  hasSellerToken,
  hasBidderToken,
  pendingAction,
  bidReceipt,
  onRetryBid,
  additionalBidderUrl,
  onBid,
  onCommand,
  onOpenSetup,
}: LoadedAuctionPanelProps) {
  const remainingSeconds = useRemainingSeconds(auction.endsAt);
  const nextMinimum = auction.nextMinimumBidCents ?? 10_000;
  const isLive = auction.state === "LIVE";

  const decimals = currencyDecimals(auction.currency);
  const scale = 10 ** decimals;
  const minimumText = (nextMinimum / scale).toFixed(decimals);
  const suggestedAmount = useRef(minimumText);

  const form = useForm({
    defaultValues: { amount: minimumText },
    onSubmit: async ({ value }) => {
      const cents = Math.round(Number(value.amount) * scale);

      if (Number.isFinite(cents) && cents >= nextMinimum) {
        await onBid(cents);
      }
    },
  });

  // Follow a rising minimum only while the field still holds the last suggestion or can no
  // longer win. A custom amount the bidder typed stays, even when someone else bids meanwhile.
  useEffect(() => {
    const typed = form.getFieldValue("amount");
    const cents = Math.round(Number(typed) * scale);

    if (typed === suggestedAmount.current || !Number.isFinite(cents) || cents < nextMinimum) {
      form.setFieldValue("amount", minimumText);
    }

    suggestedAmount.current = minimumText;
  }, [form, minimumText, nextMinimum, scale]);

  return (
    <aside className="auction-panel" aria-labelledby="auction-title">
      <div className="auction-title-row">
        <div>
          <span className={`state-label state-${auction.state.toLowerCase()}`}>
            {auction.state}
          </span>
          <h1 id="auction-title">{auction.title}</h1>
        </div>
        <span className="version-label">Sequence {auction.version}</span>
      </div>

      <div className="price-timer-row">
        <div className="current-price">
          <span>Current bid</span>
          <strong>{currency(auction.currentPriceCents, auction.currency)}</strong>
          <small>
            {auction.leaderId ? (
              <>
                leading: <em>{auction.leaderId}</em>
              </>
            ) : (
              "No bids yet"
            )}
          </small>
        </div>
        <CountdownRing seconds={remainingSeconds} total={auction.durationSeconds} />
      </div>

      <div className="minimum-line">
        <span>Next minimum</span>
        <strong>{currency(nextMinimum, auction.currency)}</strong>
      </div>
      <button
        className="bid-button"
        type="button"
        disabled={!isLive || !hasBidderToken || Boolean(pendingAction ?? onRetryBid)}
        onClick={() => {
          onBid(nextMinimum).catch(globalThis.reportError);
        }}
      >
        {pendingAction === "bid" ? (
          <LoaderCircle className="spin" size={23} />
        ) : (
          <Gavel size={23} strokeWidth={2.5} />
        )}
        {isLive ? `Bid ${currency(nextMinimum, auction.currency)}` : "Bidding unavailable"}
      </button>
      <div className="bid-receipt" role="status">
        {bidReceipt}
        {onRetryBid ? (
          <button type="button" onClick={onRetryBid}>
            Retry confirmation
          </button>
        ) : null}
      </div>
      <div className="participant-actions">
        <div className="bidder-identity">
          <ShieldCheck size={14} />
          Bidding as {bidderLabel}
        </div>
        {additionalBidderUrl ? (
          <a
            className="open-bidder-link"
            href={additionalBidderUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <UserPlus size={14} />
            Open another bidder
          </a>
        ) : null}
      </div>

      <form
        className="custom-bid"
        onSubmit={(event) => {
          event.preventDefault();
          form.handleSubmit().catch(globalThis.reportError);
        }}
      >
        <form.Field name="amount">
          {(field) => (
            <label>
              Custom bid
              <span className="money-input">
                <CircleDollarSign size={17} />
                <input
                  type="number"
                  min={nextMinimum / scale}
                  step={1 / scale}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
              </span>
            </label>
          )}
        </form.Field>
        <button
          className="secondary-button"
          type="submit"
          disabled={!isLive || !hasBidderToken || Boolean(pendingAction ?? onRetryBid)}
        >
          Place bid
        </button>
      </form>

      <SellerControls
        auction={auction}
        remainingSeconds={remainingSeconds}
        hasSellerToken={hasSellerToken}
        pendingAction={pendingAction}
        onCommand={onCommand}
        onOpenSetup={onOpenSetup}
      />
    </aside>
  );
}

interface SellerControlsProps extends Pick<
  AuctionPanelProps,
  "hasSellerToken" | "pendingAction" | "onCommand" | "onOpenSetup"
> {
  auction: AuctionView;
  remainingSeconds: number;
}

function SellerControls({
  auction,
  remainingSeconds,
  hasSellerToken,
  pendingAction,
  onCommand,
  onOpenSetup,
}: SellerControlsProps) {
  return (
    <div className="seller-controls">
      <div className="seller-heading">
        <span>Seller controls</span>
        {!hasSellerToken && (
          <button className="text-button" type="button" onClick={onOpenSetup}>
            Room setup
          </button>
        )}
      </div>
      <div className="seller-actions">
        {auction.state === "DRAFT" ? (
          <button
            className="secondary-button"
            type="button"
            disabled={!hasSellerToken || Boolean(pendingAction)}
            onClick={() => {
              onCommand("start").catch(globalThis.reportError);
            }}
          >
            <Play size={17} /> Start lot
          </button>
        ) : (
          <button
            className="secondary-button"
            type="button"
            disabled={
              auction.state !== "LIVE" ||
              remainingSeconds > 0 ||
              !hasSellerToken ||
              Boolean(pendingAction)
            }
            onClick={() => {
              onCommand("close").catch(globalThis.reportError);
            }}
          >
            <Clock3 size={17} /> Close ended lot
          </button>
        )}
        <button
          className="secondary-button danger-button"
          type="button"
          disabled={
            !["DRAFT", "LIVE"].includes(auction.state) || !hasSellerToken || Boolean(pendingAction)
          }
          onClick={() => {
            onCommand("cancel").catch(globalThis.reportError);
          }}
        >
          {pendingAction === "cancel" ? (
            <RotateCcw className="spin" size={17} />
          ) : (
            <XCircle size={17} />
          )}
          Cancel lot
        </button>
      </div>
    </div>
  );
}
