# Contributing

Thanks for your interest in Release Gate.

## Development

```bash
npm install
npm run dev        # client :5173, API :8787
npm test           # vitest: gate logic, validation, API
npm run typecheck
npm run lint       # prettier check (npm run format to fix)
npm run build && npm start
```

## Ground rules

- **Gate logic is shared.** Verdict rules live in `src/shared/gate.ts` and run
  identically in the browser (preview) and on the server (authoritative).
  Never add a client-only verdict path.
- **Missing evidence never passes.** New checks must return `incomplete`
  when their inputs are absent, not `pass`.
- **Demo data stays labeled.** Anything illustrative carries
  `provenance: "demo"` (or `demo-derived` after edits). No real customer,
  employer, or internal metrics in fixtures, screenshots, or docs.
- **Tests first for gate changes.** A threshold/verdict change needs a test
  in `tests/gate.test.ts`; an API change needs one in `tests/api.test.ts`.
- Keep dependencies minimal and installable without native builds.

## Pull requests

Small, focused PRs with a clear description of the behavior change and the
test evidence (`npm test`, `npm run typecheck`, `npm run build` output).
CI runs typecheck, tests, build, and a Docker build.
