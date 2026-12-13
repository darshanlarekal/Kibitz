import { spawn } from "node:child_process";
import { once } from "node:events";

export async function startTestServer(t, env = {}) {
  const child = spawn(process.execPath, ["--require", "./test/fixtures/queue-engine.cjs", "server.js"], {
    cwd: new URL("../../", import.meta.url),
    env: { ...process.env, ...env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  const [banner] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const port = /localhost:(\d+)/.exec(banner)[1];
  return `http://127.0.0.1:${port}/api/`;
}
