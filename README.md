# Atlas Browser

**Organization:** Engineering Atlas  
**Founder:** Gokul

Atlas Browser is a real Chromium-powered AI browser built with **Playwright**, **CDP live screencast streaming**, **Express + WebSocket**, **React 19 + TypeScript + Tailwind CSS**, an **MCP (Model Context Protocol) server** with 19 validated tools, and a Gemini-powered autonomous browser agent running the `OBSERVE → PLAN → ACT → VERIFY → RECOVER` loop.

## Repository Structure

```text
├── server.ts                  # Unified Express + WebSocket + Vite entry point
├── shared/
│   └── types.ts               # Shared TypeScript contracts (tabs, media, MCP, agent, tests)
├── server/
│   ├── browserManager.ts      # Real Playwright Chromium engine, sessions, tabs, CDP screencast
│   ├── mediaController.ts     # Real HTML5 & YouTube playback inspection & controls
│   ├── mcpServer.ts           # MCP JSON-RPC 2.0 server & 19 Zod-validated browser tools
│   ├── aiAgent.ts             # Autonomous Gemini browser agent with safety confirmations
│   ├── sandbox.ts             # Deterministic HTML5 test fixtures & ffmpeg VP8/Opus video
│   ├── security.ts            # URL/SSRF validation, path confinement, redaction, sensitive-action checks
│   ├── store.ts               # Persistent store for bookmarks, history, downloads & preferences
│   ├── logger.ts              # Structured JSON logger with request IDs
│   ├── testRunner.ts          # 15-test automated Chromium verification suite
│   └── runTestsCli.ts         # CLI runner for `npm run test:atlas`
├── src/
│   ├── App.tsx                # Atlas Browser shell (tabs, toolbar, address bar, mobile nav)
│   ├── index.css              # Tailwind CSS v4 + dual-theme (@custom-variant dark)
│   ├── lib/api.ts             # Typed REST API client
│   └── components/
│       ├── BrowserViewport.tsx # Interactive live CDP canvas + media playback controls
│       ├── NewTabPage.tsx      # Start page with quick launch, bookmarks & history
│       └── SidePanel.tsx       # AI Agent, Library, Downloads, MCP Runner, Tests & Settings
└── .env.example               # Environment variable documentation
```

## Quick Start

1. Install dependencies:
   ```bash
   npm install
   ```
2. Ensure Chromium is available via Playwright (`PLAYWRIGHT_BROWSERS_PATH` or `PLAYWRIGHT_CHROMIUM_PATH`).
3. Configure `.env` using `.env.example` (`GEMINI_API_KEY` is required for the autonomous AI agent).
4. Start the full-stack server:
   ```bash
   npm run dev
   ```
5. Run the real Chromium verification suite:
   ```bash
   npm run test:atlas
   # Include external Google & YouTube live smoke checks:
   ATLAS_LIVE_SMOKE=true npm run test:atlas
   ```

## MCP Integration

Atlas exposes a stateless **MCP Streamable HTTP** endpoint:

- **Primary endpoint:** `https://YOUR-ATLAS-HOST/mcp`
- **Transport:** HTTP POST with JSON-RPC 2.0; JSON responses. The legacy `/api/mcp` path remains available.
- **Methods:** `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
- **SSE:** Server-initiated GET/SSE streams are not implemented; GET returns HTTP 405.
- **Authentication:** Set a long random `ATLAS_MCP_TOKEN`; clients must send `Authorization: Bearer <token>`. Do not expose the endpoint without authentication on a public deployment.
- **Session model:** Stateless MCP transport; browser sessions are selected explicitly by each tool's `sessionId` argument.

Example smoke test after deployment:

```bash
curl -i https://YOUR-ATLAS-HOST/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer YOUR_ATLAS_MCP_TOKEN' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"atlas-smoke-test","version":"1.0.0"}}}'
```

For ChatGPT, use the remote MCP connector flow only where custom connectors are available on the account; this repository change does not itself connect an account. Configure the deployed HTTPS URL and the same bearer credential in the connector's authentication setup. Never paste the token into chat or commit it to Git.

Exposed tools: `browser_navigate`, `browser_back`, `browser_forward`, `browser_reload`, `browser_new_tab`, `browser_close_tab`, `browser_switch_tab`, `browser_click`, `browser_type`, `browser_fill`, `browser_select`, `browser_hover`, `browser_scroll`, `browser_press_key`, `browser_wait`, `browser_extract`, `browser_screenshot`, `browser_get_state`, `browser_playback_state`.

## Production Deployment Architecture

- **Persistent Chromium Backend (Render / Fly.io / Cloud Run):** Hosts `server.ts` so long-running Chromium browser sessions and WebSocket CDP streams remain alive.
- **Frontend & Edge API (Vercel, optional split):** Can serve the static Vite bundle pointed at the persistent backend URL.
- **User Preferences & App Data (Supabase, optional):** Use for cross-device preferences, bookmarks, and history—never store browser cookies, passwords, or auth tokens there.
