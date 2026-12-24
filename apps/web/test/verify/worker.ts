// The real web Worker with shared auth replaced, so sign-in works locally with made-up users.
// Requests to shared auth still leave through the runtime's fetch; they arrive back here.
import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import server from "../../src/server";

const issuer = "https://auth.aranlucas.workers.dev/api/auth";

const standIn = `${env.BETTER_AUTH_URL}/verify/shared-auth`;

/** Shared-auth paths that were requested, in order. GET /verify/requests lists them. */
const requests: string[] = [];

let keys: ReturnType<typeof generateKeyPair> | undefined;

function signingKeys() {
  keys ??= generateKeyPair("RS256");

  return keys;
}

const runtimeFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const request = new Request(input, init);

  return runtimeFetch(
    request.url.startsWith(issuer)
      ? new Request(standIn + request.url.slice(issuer.length), request)
      : request,
  );
};

/** Shared auth's sign-in page: pick a user. mallory's UserInfo answers with a redirect. */
function signInPage(url: URL) {
  const user = url.searchParams.get("user");

  if (!user) {
    const links = ["alice", "bob", "carol", "victor", "stranger", "mallory"].map((name) => {
      url.searchParams.set("user", name);

      return `<p><a href="${url.href.replaceAll("&", "&amp;")}">Sign in as ${name}</a></p>`;
    });

    return new Response(links.join(""), { headers: { "Content-Type": "text/html" } });
  }

  const callback = new URL(url.searchParams.get("redirect_uri") ?? "/", url);
  // The code carries the chosen user and the login's nonce.
  callback.searchParams.set("code", `${user}.${url.searchParams.get("nonce") ?? ""}`);
  callback.searchParams.set("state", url.searchParams.get("state") ?? "");

  return Response.redirect(callback.href, 302);
}

async function token(request: Request) {
  const code = new URLSearchParams(await request.text()).get("code") ?? "";
  const [user = "", nonce = ""] = code.split(".");
  const { privateKey } = await signingKeys();

  return Response.json({
    access_token: user,
    token_type: "Bearer",
    expires_in: 3600,
    scope: "openid profile email",
    id_token: await new SignJWT({ nonce })
      .setProtectedHeader({ alg: "RS256", kid: "verify" })
      .setIssuer(issuer)
      .setAudience("verify")
      .setSubject(user)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey),
  });
}

async function sharedAuth(request: Request, url: URL, path: string) {
  requests.push(path);
  const user = request.headers.get("Authorization")?.replace("Bearer ", "");

  switch (path) {
    case "/.well-known/openid-configuration":
      return Response.json({
        issuer,
        authorization_endpoint: `${standIn}/oauth2/authorize`,
        token_endpoint: `${issuer}/oauth2/token`,
        userinfo_endpoint: `${issuer}/oauth2/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ["RS256"],
      });

    case "/jwks": {
      const jwk = await exportJWK((await signingKeys()).publicKey);

      return Response.json({ keys: [{ ...jwk, kid: "verify", alg: "RS256", use: "sig" }] });
    }

    case "/oauth2/authorize":
      return signInPage(url);
    case "/oauth2/token":
      return token(request);
    case "/oauth2/userinfo":
      return user === "mallory"
        ? Response.redirect(`${standIn}/moved`, 302)
        : Response.json({ sub: user, name: user });
    // Following mallory's redirect would find a valid profile.
    case "/moved":
      return Response.json({ sub: "mallory", name: "mallory" });
    default:
      return new Response(null, { status: 404 });
  }
}

const prefix = new URL(standIn).pathname;

export default {
  fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/verify/requests") {
      return Response.json(requests);
    }

    return url.pathname.startsWith(prefix)
      ? sharedAuth(request, url, url.pathname.slice(prefix.length))
      : server.fetch(request);
  },
} satisfies ExportedHandler<Env>;
