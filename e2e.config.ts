import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defineConfig, defineService } from "e2e";
import { web } from "@e2e-dev/web";

const worker = defineService({
  async *start({ signal }) {
    const { createServer } = await import("vite");

    const server = await createServer({
      mode: "e2e",
      server: { host: "127.0.0.1", port: 0 },
    });

    try {
      await server.listen();
      const url = server.resolvedUrls?.local[0];

      if (!url || !(await fetch(new URL("/health", url), { signal })).ok) {
        throw new Error("The local e2e Worker failed its health check");
      }

      const api = new URL(url).origin;

      const { stdout } = await promisify(execFile)(
        "pnpm",
        ["test:integration", api, "--no-report"],
        { signal },
      );

      process.stdout.write(stdout);

      yield { api };
    } finally {
      await server.close();
    }
  },
});

export default defineConfig({
  services: { worker },
  tests: "e2e/**/*.e2e.ts",
  targets: [
    {
      engine: web(),
      app: {
        url: "http://127.0.0.1:3000",
        command: {
          executable: "pnpm",
          args: [
            "--filter",
            "gavel-live-web",
            "exec",
            "vite",
            "--host",
            "127.0.0.1",
            "--port",
            "3000",
            "--strictPort",
          ],
          log: ".e2e/logs/web.log",
        },
      },
    },
  ],
  workers: 1,
  retries: 0,
  timeout: 90_000,
  assertionTimeout: 15_000,
  trace: "retain-on-failure",
  video: "retain-on-failure",
  reporters: ["list", "junit"],
});
