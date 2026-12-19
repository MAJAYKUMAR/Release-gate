#!/usr/bin/env node
// Dev runner: API server (tsx watch, :8787) + Vite client (:5173, proxies /api).
import { spawn } from "node:child_process";

const procs = [
  spawn("npx", ["tsx", "watch", "server/index.ts"], { stdio: "inherit" }),
  spawn("npx", ["vite", "--port", "5173"], { stdio: "inherit" }),
];
const stop = () => procs.forEach((p) => p.kill("SIGTERM"));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
procs.forEach((p) =>
  p.on("exit", (code) => {
    if (code) {
      stop();
      process.exit(code);
    }
  }),
);
console.log(
  "Release Gate dev: client http://localhost:5173 · API http://localhost:8787",
);
