import { useSyncExternalStore } from "react";
import { HeadContent, Scripts, createRootRouteWithContext } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { Toaster } from "sonner";

import appCss from "../styles.css?url";

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "Gavel Live · Auction test room",
      },
      {
        name: "description",
        content: "Host a timed auction, place bids and follow the winning offer as it changes.",
      },
      {
        name: "theme-color",
        content: "#0a0b0a",
      },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      {
        rel: "icon",
        type: "image/svg+xml",
        href: "/favicon.svg",
      },
      {
        rel: "apple-touch-icon",
        href: "/apple-touch-icon.png",
      },
    ],
  }),
  shellComponent: RootDocument,
});

interface RootDocumentProps {
  children: React.ReactNode;
}

const subscribeToHydration = () => () => {};

const clientReady = () => true;

const serverReady = () => false;

export function RootDocument({ children }: RootDocumentProps) {
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);

  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body data-hydrated={hydrated}>
        {children}
        <Toaster theme="dark" position="bottom-right" richColors />
        <Scripts />
      </body>
    </html>
  );
}
