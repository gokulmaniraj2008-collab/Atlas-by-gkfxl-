# Atlas Browser — Repository Audit (2026-12-20)

## Scope
Static review of the `main` branch source: server routes, Chromium manager, navigation validation, WebSocket screencast/input, MCP handlers, and frontend API client.

## Confirmed architecture
- Playwright Chromium is launched by the persistent Node server.
- Each session receives its own BrowserContext and tab collection.
- The frontend receives CDP screencast JPEG frames over `/ws/browser`.
- REST and MCP interfaces expose navigation, interaction, extraction, screenshots, media telemetry, and agent operations.
- A deterministic Playwright test runner is included.

## Findings requiring attention

### Critical — Public control-plane exposure unless deployment provides an external access boundary
Most `/api/*` routes and `/ws/browser` accept browser-control requests without application authentication. The optional `ATLAS_MCP_TOKEN` protects only `POST /api/mcp`; it does not protect `/api/mcp/call`, the browser REST endpoints, or the WebSocket. If the service is internet-accessible, an unauthenticated caller may be able to navigate and interact with browser sessions, inspect pages, and invoke agent actions.

**Required fix:** introduce one shared authentication/authorization layer for all control-plane REST routes and WebSocket upgrades; do not rely on an optional MCP-only token. Keep health checks intentionally public only if desired. Bind every session to an authenticated principal rather than trusting a caller-supplied session ID.

### High — Navigation validation does not cover redirects or DNS resolution
`resolveNavigationInput` blocks several literal private IP ranges and metadata hostnames before navigation. However, the browser navigation path follows redirects, and the validation shown is applied only to the initial URL. A public hostname may also resolve to a private address. This leaves SSRF exposure possible in hosted deployments.

**Required fix:** enforce destination policy at the network-request layer for every request and redirect, resolve and validate destination IPs, and explicitly allow only required local sandbox routes. Add tests for redirect-to-loopback, metadata endpoints, IPv6 local ranges, and DNS rebinding cases.

### High — WebSocket browser input is not independently authorized
The WebSocket connection accepts subscriptions and pointer/key events without an authentication check. Session IDs are caller supplied and sanitized, not authorization credentials.

**Required fix:** authenticate during upgrade, authorize session ownership on subscribe, and reject input for sessions/tabs not owned by the connection.

### Medium — Session persistence stores browser storage state
Persistent Playwright storage state can contain cookies and origin storage. The code writes it under the configured data directory. Ensure the directory is private, excluded from version control, backed by encrypted persistent storage where appropriate, and never exposed through static hosting or download routes.

### Medium — Runtime verification remains necessary
Static inspection cannot prove Chromium availability, WebSocket frame delivery, YouTube playback, or MCP interoperability in the deployed environment. Run the included test suite on the actual persistent Chromium host and then perform a live Google/YouTube smoke test.

## Recommended implementation order
1. Add shared authentication and session ownership for REST + WebSocket + MCP.
2. Enforce SSRF policy for every browser network request and redirect.
3. Add security regression tests for the above cases.
4. Verify Chromium launch and screenshot/frame streaming on the deployment host.
5. Verify YouTube playback and MCP initialize/list/call from a real client.

## Verification status
- Static source review: completed for the files listed above.
- Local build/typecheck: not run in this review.
- Chromium runtime tests: not run in this review.
- Live external-site tests: not run in this review.

Do not describe the browser as production-secure or runtime-verified until the outstanding controls and deployment tests pass.
