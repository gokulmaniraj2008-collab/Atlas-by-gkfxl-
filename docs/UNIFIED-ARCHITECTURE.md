# Atlas unified browser architecture (v1)

## Purpose
This document records the provider boundary for unifying the existing Electron desktop browser and hosted Playwright browser. It is an incremental integration contract, not a claim that the providers are already unified.

## Existing implementation discovered
- Desktop: Electron + React/Vite + Express + Playwright, with an Atlas-managed provider and optional Chrome DevTools MCP provider. Browser routes are currently under `/api/session/*`, `/api/tabs/*`, and `/api/browser/*`; MCP is exposed through `/mcp` and `/api/mcp`; agent routes are under `/api/agent/*`.
- Cloud: Vercel API routes proxy to a Render session manager. The session manager exposes `/health`, `/v1/sessions`, and per-session `/actions`. The hosted UI currently holds a short-lived session capability token in session storage.
- The current products do not share a common runtime provider interface or a common identity/session lifecycle.

## Target boundary
Application and agent logic must depend on `BrowserProvider`, not on Playwright, Electron, Render, or provider-specific HTTP routes. See `shared/provider-contract.ts` for the first typed contract.

Provider IDs:
- `local`: browser process owned by the desktop application.
- `cloud`: remote browser session managed by the hosted service.

A provider must expose capabilities, create/close session, list tabs, navigate, observe, and execute an action. Results use a common success/error envelope and must distinguish action execution from verified outcome.

## Security invariants
1. Resolve the principal from verified server-side authentication; never trust a client-supplied user ID.
2. Every session lookup and mutation must check ownership on the server.
3. Provider selection is not authorization. Re-check permissions at the provider boundary.
4. Session capability tokens are secrets: keep them out of UI payloads, logs and AI memory; hosted tokens are encrypted at rest with AES-256-GCM.
5. Sensitive actions (payments, purchases, sending messages, account changes, destructive operations, credential submission) require an explicit approval record before execution.
6. Validate navigation destinations and redirects at the point of network access; do not rely solely on UI validation.
7. Upload/download limits and MIME/content validation must be enforced server-side.

## Incremental migration sequence
1. Introduce and test the provider-neutral types (implemented).
2. Implement desktop and cloud adapters over the existing engines (first versions implemented).
3. Add provider registries and explicit provider selection primitives (implemented; automatic cross-provider policy remains future work).
4. Route desktop MCP browser actions through the local adapter and bind AI-agent sessions to the same provider ownership guard (implemented for Atlas-managed desktop runs).
5. Add adapter ownership/action tests and cloud credential-store/contract tests (implemented; real provider smoke coverage remains incomplete).
6. Migrate the rest of the UI, workflow and file-transfer callers to the shared service boundary.

## Compatibility policy
Do not remove or rename existing routes during the adapter phase. Keep existing MCP tool names stable until equivalent contract tests pass. Any later route deprecation requires a documented migration window.

## Verification status
The branch now contains first-generation local and cloud adapters, registries, provider-backed desktop MCP actions, AI-agent session binding, cloud Supabase identity and encrypted session credentials. It does not yet provide shared desktop/cloud login, automatic cross-provider session migration, durable cloud browser state, cloud memory, workflow studio, or multi-agent execution.


## Adapter implementation update
- `server/localBrowserProvider.ts` maps the provider contract to the existing Electron-owned `BrowserManager`.
- `server/providerRegistry.ts` adds explicit provider registration and availability checks.
- `BrowserManager.closeSession` now closes one isolated context and its tabs without shutting down the shared Chromium process.
- The desktop MCP gateway exposes provider session and action tools using a fixed `local-desktop` principal; this is suitable only for the single-user local desktop process and is not multi-user authentication. Do not expose this identity model on a public or shared server.
- The AI agent claims its existing local session before running; its subsequent supported browser actions are routed through the provider adapter. Some observations and media operations still use `BrowserManager` directly.
- The local adapter currently supports uploads and downloads through the existing `BrowserManager` file-transfer implementation, subject to its existing limits.

## Ownership hardening update
- Local provider sessions are bound in the adapter to the principal that created them; mismatched principals are denied.
- This is an in-process ownership guard, not a replacement for the desktop host's missing verified authentication boundary. Provider methods remain internal until that boundary exists.

## Current verification boundary
- Desktop Chromium smoke previously passed on the provider foundation commit. A later CI run caught strict TypeScript errors in the new provider test fixtures; those fixtures have been corrected and a fresh run is pending.
- Cloud PR #3 passed TypeScript build, full unit/security/session-manager/contract/credential-store tests and mobile browser tests. Live Render/MCP deployment smoke is intentionally skipped for pull requests.
- Neither PR has been merged. No production Supabase migration or deployment is claimed.

- Provider registry tests verify explicit local/cloud selection and ensure an unavailable preferred provider is not silently replaced by another execution location.

## Orchestration update
- `server/browserOrchestrator.ts` now provides the desktop MCP provider-session boundary: explicit provider selection, capability checks before creation, HTTP(S)-only start URLs, provider/session identity consistency checks, and fail-closed behavior when the selected provider is absent.
- Desktop provider session and action MCP tools now route through this orchestrator. The desktop registry currently contains only the local adapter; selecting `cloud` from this separate process correctly fails closed because no authenticated cloud RPC adapter is registered.
- `tests/browser-orchestrator.test.ts` covers explicit selection, unavailable providers, and invalid start URLs and is included in `test:desktop`.
- This is a consistent orchestration boundary in each repository, not yet a shared cross-process coordinator or session migration system.


## Session routing hardening
- The desktop orchestrator now binds created sessions to the creating provider and principal in process memory; later actions and close operations enforce that binding and reject mismatched owners or provider overrides. This mapping is process-local and is not a durable cross-deployment session directory.
