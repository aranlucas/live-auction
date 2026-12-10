import type { Auction } from "@/auction";

declare global {
  namespace Cloudflare {
    interface Env {
      // Test-only binding from vitest.config.ts used by listDurableObjectIds().
      AUCTIONS: DurableObjectNamespace<Auction>;
    }
  }
}
