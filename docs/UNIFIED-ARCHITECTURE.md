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
4. Session capability tokens are secrets: hash at rest, compare in constant time, never log or put them in AI memory.
5. Sensitive actions (payments, purchases, sending messages, account changes, destructive operations, credential submission) require an explicit approval record before execution.
6. Validate navigation destinations and redirects at the point of network access; do not rely solely on UI validation.
7. Upload/download limits and MIME/content validation must be enforced server-side.

## Incremental migration sequence
1. Introduce and test the provider-neutral types (this branch).
2. Implement a desktop adapter over `browserManager` and the existing route/MCP execution layer.
3. Implement a cloud adapter over the Vercel-to-Render session API.
4. Add a registry and explicit provider policy (user preference, capability, availability, permission).
5. Route AI-agent operations through the registry; keep approval and verification logic above providers.
6. Add cross-provider contract tests using fake providers, then run real desktop/cloud smoke tests.
7. Migrate UI, MCP, workflow and file-transfer callers to the shared service boundary.

## Compatibility policy
Do not remove or rename existing routes during the adapter phase. Keep existing MCP tool names stable until equivalent contract tests pass. Any later route deprecation requires a documented migration window.

## Verification status
This branch adds the first type-level provider boundary only. It does not yet implement adapters, shared login, cross-provider session migration, cloud memory, workflow studio, or multi-agent execution. Build and test verification must be recorded after running the repository CI.


## Adapter implementation update
- `server/localBrowserProvider.ts` maps the provider contract to the existing Electron-owned `BrowserManager`.
- `server/providerRegistry.ts` adds explicit provider registration and availability checks.
- `BrowserManager.closeSession` now closes one isolated context and its tabs without shutting down the shared Chromium process.
- The local adapter is server-internal only. The current desktop HTTP routes do not yet establish a verified user principal, so do not expose provider methods through new routes until the local authentication/authorization boundary is implemented.
- Local upload and download capabilities are reported as unavailable through this adapter until a supported, verified transfer API is added.

## Ownership hardening update
- Local provider sessions are bound in the adapter to the principal that created them; mismatched principals are denied.
- This is an in-process ownership guard, not a replacement for the desktop host's missing verified authentication boundary. Provider methods remain internal until that boundary exists.
