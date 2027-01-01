import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHydrated, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AccountControls } from "#/components/account-controls";
import { ActivityFeed } from "#/components/activity-feed";
import { AuctionPanel } from "#/components/auction-panel";
import { EventLedger } from "#/components/event-ledger";
import { LiveStage } from "#/components/live-stage";
import { RoomHeader } from "#/components/room-header";
import { useAccount } from "#/hooks/use-account";
import { useAuctionRoom } from "#/hooks/use-auction-room";
import { hostedLotConfig, withAccountCredentials } from "#/lib/account";
import {
  AuctionApiError,
  bestReadToken,
  command,
  createAuction,
  errorMessage,
  placeBid,
  requestDemoBidderSession,
  requestDemoSession,
} from "#/lib/auction-api";
import { restoreRoomConfig, defaultRoomConfig, type TestRoomConfig } from "#/lib/room-config";
import { currency, tokenSubject } from "#/lib/format";

interface AuctionRoomPageProps {
  routeAuctionId?: string;
  routeApiBaseUrl?: string;
  autoJoin?: boolean;
}

type RoomAction = { type: "create" } | { type: "command"; action: "start" | "close" | "cancel" };

interface BidRequest {
  amountCents: number;
  key: string;
}

/** A retry was refused before the auction could say whether it accepted the original request. */
class UnconfirmedBidError extends Error {}

function isRefusedBeforeAuction(error: Error) {
  return error instanceof AuctionApiError && (error.status === 401 || error.status === 429);
}

function isBidRejection(error: Error) {
  return error instanceof AuctionApiError && error.status < 500 && error.code !== "HTTP_ERROR";
}

const storageKey = "gavel-live:test-room";

const SetupDialog = lazy(() =>
  import("#/components/setup-dialog").then((module) => ({
    default: module.SetupDialog,
  })),
);

export function AuctionRoomPage(props: AuctionRoomPageProps) {
  const storageReady = useHydrated();

  return (
    <AuctionRoom
      key={`${String(props.autoJoin ?? false)}:${props.routeAuctionId ?? ""}:${props.routeApiBaseUrl ?? ""}:${String(storageReady)}`}
      {...props}
      storageReady={storageReady}
    />
  );
}

interface AuctionRoomProps extends AuctionRoomPageProps {
  storageReady: boolean;
}

function AuctionRoom({
  routeAuctionId,
  routeApiBaseUrl,
  autoJoin = false,
  storageReady,
}: AuctionRoomProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [initial] = useState(() => {
    const route = { routeAuctionId, routeApiBaseUrl, autoJoin };

    if (!storageReady || typeof window === "undefined") {
      return restoreRoomConfig(route, null);
    }

    try {
      const cached = queryClient.getQueryData<string>(["room-config"]);

      return restoreRoomConfig(route, cached ?? window.sessionStorage.getItem(storageKey));
    } catch {
      return restoreRoomConfig(route, queryClient.getQueryData<string>(["room-config"]) ?? null);
    }
  });

  const [config, setConfig] = useState(initial.value);

  const [setupOpen, setSetupOpen] = useState(false);
  const autoJoinStarted = useRef(false);

  const navigateToAuction = useCallback(
    (nextConfig: TestRoomConfig) => {
      navigate({
        to: "/auctions/$auctionId",
        params: { auctionId: nextConfig.auctionId },
        search: {
          api:
            nextConfig.apiBaseUrl === defaultRoomConfig.apiBaseUrl
              ? undefined
              : nextConfig.apiBaseUrl,
        },
        replace: true,
      }).catch(globalThis.reportError);
    },
    [navigate],
  );

  const saveConfig = useCallback(
    (nextConfig: TestRoomConfig) => {
      setConfig(nextConfig);
      queryClient.setQueryData(["room-config"], JSON.stringify(nextConfig));

      try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(nextConfig));
      } catch {
        // A blocked or full session store must not interrupt the in-memory room.
      }

      navigateToAuction(nextConfig);
    },
    [navigateToAuction, queryClient],
  );

  useEffect(() => {
    if (storageReady && initial.restored && !autoJoin && !routeAuctionId && config.auctionId) {
      navigateToAuction(config);
    }
  }, [autoJoin, config, initial.restored, navigateToAuction, routeAuctionId, storageReady]);

  const account = useAccount();

  // The signed-in account acts only in rooms on its own API that have no pasted credentials.
  // Saved room state never holds the account token.
  const roomConfig = useMemo(
    () => withAccountCredentials(config, account.token),
    [account.token, config],
  );

  const room = useAuctionRoom(roomConfig);

  const mutation = useMutation({
    mutationFn: (action: RoomAction) => {
      if (action.type === "create") {
        return createAuction(roomConfig);
      }

      return command(roomConfig, action.action);
    },
    onSuccess: async (result) => {
      toast.success(result.event.type);
      await queryClient.invalidateQueries({ queryKey: ["auction"] });
      await queryClient.invalidateQueries({ queryKey: ["auction-history"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const unconfirmedBidKey = useRef<string | null>(null);

  const sendBid = ({ amountCents, key }: BidRequest) =>
    placeBid(roomConfig, amountCents, key).catch((error: Error) => {
      if (unconfirmedBidKey.current === key && isRefusedBeforeAuction(error)) {
        throw new UnconfirmedBidError(errorMessage(error), { cause: error });
      }

      if (!isBidRejection(error)) {
        unconfirmedBidKey.current = key;
      }

      throw error;
    });

  const bid = useMutation({
    // The token is left out so a scheduled account-token refresh keeps the pending bid and receipt.
    mutationKey: ["bid", roomConfig.apiBaseUrl, roomConfig.auctionId],
    mutationFn: sendBid,
    retry: (failures, error) =>
      failures === 0 && !isBidRejection(error) && !(error instanceof UnconfirmedBidError),
    retryDelay: 250,
    onSuccess: (result) => {
      toast.success(result.event.type);
      queryClient.invalidateQueries({ queryKey: ["auction"] }).catch(globalThis.reportError);
      queryClient
        .invalidateQueries({ queryKey: ["auction-history"] })
        .catch(globalThis.reportError);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  let bidReceipt = "";
  const unconfirmed = bid.isError && !isBidRejection(bid.error);

  if (bid.variables && room.auction) {
    const amount = currency(bid.variables.amountCents, room.auction.currency);

    if (bid.isPending || unconfirmed) {
      bidReceipt = `Bid pending · ${amount}`;
    } else if (bid.isError) {
      bidReceipt = `Bid rejected · ${amount} · ${bid.error.message}`;
    } else if (bid.data?.event.type === "bid.accepted") {
      const { event, auction } = bid.data;
      bidReceipt = `Bid accepted · ${currency(event.payload.amountCents, auction.currency)} · Event #${event.sequence}`;

      if (room.auction.version > event.sequence && room.auction.leaderId !== event.actorId) {
        bidReceipt += " · Outbid";
      }
    }
  }

  const launchMutation = useMutation({
    mutationFn: async () => {
      const nextConfig = await requestDemoSession(config.apiBaseUrl);
      saveConfig(nextConfig);
      await createAuction(nextConfig);
      await command(nextConfig, "start");

      return nextConfig;
    },
    onSuccess: async () => {
      toast.success("Your demo auction is live");
      await queryClient.invalidateQueries({ queryKey: ["auction"] });
      await queryClient.invalidateQueries({ queryKey: ["auction-history"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const joinMutation = useMutation({
    mutationFn: async () => {
      const auctionId = routeAuctionId ?? config.auctionId;
      const nextConfig = await requestDemoBidderSession(config.apiBaseUrl, auctionId);
      saveConfig(nextConfig);

      return nextConfig;
    },
    onSuccess: async (nextConfig) => {
      toast.success(`Joined as ${tokenSubject(nextConfig.bidderToken)}`);
      await queryClient.invalidateQueries({ queryKey: ["auction"] });
      await queryClient.invalidateQueries({ queryKey: ["auction-history"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const launchDemo = async () => {
    try {
      await launchMutation.mutateAsync();

      return true;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    if (!storageReady || !autoJoin || !routeAuctionId || autoJoinStarted.current) {
      return;
    }

    autoJoinStarted.current = true;
    joinMutation.mutate();
  }, [autoJoin, joinMutation, routeAuctionId, storageReady]);

  const pendingAction = mutation.isPending
    ? mutation.variables.type === "command"
      ? mutation.variables.action
      : mutation.variables.type
    : null;

  const queryError = room.auctionQuery.error;

  const isMissing =
    queryError instanceof Error && queryError.message.toLowerCase().includes("not found");

  const isDemoAuction = (routeAuctionId ?? room.auction?.id)?.startsWith("demo-") ?? false;

  const additionalBidderUrl = room.auction?.id.startsWith("demo-")
    ? `/auctions/${encodeURIComponent(room.auction.id)}/join${
        config.apiBaseUrl === defaultRoomConfig.apiBaseUrl
          ? ""
          : `?api=${encodeURIComponent(config.apiBaseUrl)}`
      }`
    : undefined;

  return (
    <div className="app-shell">
      <RoomHeader
        connectionLabel={room.connectionLabel}
        connected={room.connected}
        apiDocsUrl={new URL("/openapi.json", config.apiBaseUrl).toString()}
        onOpenSetup={() => setSetupOpen(true)}
        accountControls={
          storageReady ? (
            <AccountControls
              account={account}
              onHostLot={() => {
                if (account.token) {
                  saveConfig(hostedLotConfig(account.token));
                }
              }}
            />
          ) : null
        }
      />

      <main className="room-layout" id="room" tabIndex={-1}>
        <div className="stage-column">
          <LiveStage auction={room.auction} />
          <ActivityFeed events={room.events} currencyCode={room.auction?.currency} />
        </div>
        <div className="control-column">
          {account.tokenError && (
            <div className="error-banner" role="alert">
              {errorMessage(account.tokenError)}
            </div>
          )}
          {queryError && !isMissing ? (
            <div className="error-banner" role="alert">
              <AlertTriangle size={18} />
              <span>{errorMessage(queryError)}</span>
              <button
                type="button"
                onClick={() => {
                  room.auctionQuery.refetch().catch(globalThis.reportError);
                }}
              >
                <RefreshCw size={15} /> Retry
              </button>
            </div>
          ) : null}
          <AuctionPanel
            auction={room.auction}
            roomAuctionId={routeAuctionId}
            bidderLabel={tokenSubject(roomConfig.bidderToken)}
            hasSellerToken={Boolean(roomConfig.sellerToken)}
            hasBidderToken={Boolean(roomConfig.bidderToken)}
            hasCredentials={Boolean(bestReadToken(roomConfig))}
            launchingDemo={launchMutation.isPending}
            joiningDemo={joinMutation.isPending}
            pendingAction={bid.isPending ? "bid" : pendingAction}
            bidReceipt={bidReceipt}
            onRetryBid={unconfirmed ? () => bid.mutate(bid.variables) : undefined}
            additionalBidderUrl={additionalBidderUrl}
            onBid={async (amountCents) => {
              try {
                await bid.mutateAsync({ amountCents, key: `bid-${crypto.randomUUID()}` });
              } catch {
                // The mutation's onError already reports the rejection to the bidder.
              }
            }}
            onCreate={async () => {
              await mutation.mutateAsync({ type: "create" });
            }}
            onCommand={async (action) => {
              await mutation.mutateAsync({ type: "command", action });
            }}
            onJoinDemo={() => joinMutation.mutate()}
            onLaunchDemo={launchDemo}
            onOpenSetup={() => setSetupOpen(true)}
            showJoinDemo={isDemoAuction && !roomConfig.bidderToken}
          />
          <EventLedger
            events={room.events}
            connected={room.connected}
            currencyCode={room.auction?.currency}
          />
        </div>
      </main>

      <Suspense fallback={null}>
        <SetupDialog
          config={config}
          open={setupOpen}
          onOpenChange={setSetupOpen}
          onSave={saveConfig}
          onLaunchDemo={launchDemo}
          launchingDemo={launchMutation.isPending}
        />
      </Suspense>
    </div>
  );
}
