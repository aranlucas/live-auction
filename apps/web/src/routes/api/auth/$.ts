import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { authResponse } from "#/server/auth";

interface HandlerContext {
  request: Request;
}

const handle = ({ request }: HandlerContext) => authResponse(request, env);

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
    },
  },
});
