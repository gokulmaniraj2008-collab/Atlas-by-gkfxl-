import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { z } from 'zod';
import type { McpToolDefinition } from '../shared/types.ts';
import { log } from './logger.ts';

export type BrowserProviderMode = 'atlas-managed' | 'chrome-mcp-launch' | 'chrome-mcp-cdp';
export type ProviderConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

const TOOL_PREFIX = 'chrome_devtools_';
const CDP_URL = 'http://127.0.0.1:9222';
const MCP_VERSION = '2025-03-26';
const TOOL_TIMEOUT_MS = 60_000;

const toolSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional().default(''),
  inputSchema: z.object({
    type: z.literal('object'),
    properties: z.record(z.string(), z.unknown()).optional().default({}),
    required: z.array(z.string()).optional(),
  }).passthrough(),
}).passthrough();

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface OfficialChromeMcpStatus {
  selectedProvider: BrowserProviderMode;
  state: ProviderConnectionState;
  connection: 'mcp-connected' | 'mcp-disconnected' | 'unknown';
  browserVersion: null;
  browserProcessRunning: boolean | null;
  activeTabCount: null;
  toolCount: number;
  lastError: string | null;
  cdpUrl: string | null;
}

class OfficialChromeMcpProvider {
  private process: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<number, PendingRequest>();
  private sequence = 0;
  private buffer = '';
  private generation = 0;
  private selectedProvider: BrowserProviderMode = 'atlas-managed';
  private state: ProviderConnectionState = 'disconnected';
  private lastError: string | null = null;
  private tools: McpToolDefinition[] = [];

  getStatus(): OfficialChromeMcpStatus {
    const external = this.selectedProvider !== 'atlas-managed';
    return {
      selectedProvider: this.selectedProvider,
      state: external ? this.state : 'disconnected',
      connection: external && this.state === 'connected' ? 'mcp-connected' : 'mcp-disconnected',
      browserVersion: null,
      browserProcessRunning: external && this.state === 'connected' ? null : false,
      activeTabCount: null,
      toolCount: this.tools.length,
      lastError: this.lastError,
      cdpUrl: this.selectedProvider === 'chrome-mcp-cdp' ? CDP_URL : null,
    };
  }

  getTools(): McpToolDefinition[] {
    return this.tools.map((tool) => ({
      ...tool,
      name: `${TOOL_PREFIX}${tool.name}`,
    }));
  }

  async select(mode: BrowserProviderMode): Promise<OfficialChromeMcpStatus> {
    if (mode === 'atlas-managed') {
      await this.stop();
      this.selectedProvider = mode;
      this.lastError = null;
      return this.getStatus();
    }

    if (this.selectedProvider === mode && this.state === 'connected') {
      return this.getStatus();
    }

    await this.stop();
    this.selectedProvider = mode;
    this.state = 'connecting';
    this.lastError = null;
    const generation = this.generation;

    try {
      const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      const args = ['-y', 'chrome-devtools-mcp@latest', '--no-usage-statistics'];
      if (mode === 'chrome-mcp-cdp') args.push(`--browser-url=${CDP_URL}`);
      const child = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
        windowsHide: true,
        env: {
          ...process.env,
          CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: 'true',
        },
      });
      this.process = child;
      this.attachProcess(child, generation);
      await this.request('initialize', {
        protocolVersion: MCP_VERSION,
        capabilities: {},
        clientInfo: { name: 'atlas-browser', version: '1.0.0' },
      });
      this.notify('notifications/initialized');
      const result = await this.request('tools/list', {});
      const parsedTools = z.array(toolSchema).safeParse(
        result && typeof result === 'object' && 'tools' in result
          ? (result as { tools: unknown }).tools
          : null,
      );
      if (!parsedTools.success) {
        throw new Error('Chrome DevTools MCP returned an invalid tools/list response.');
      }
      if (generation !== this.generation) throw new Error('Chrome DevTools MCP connection was canceled.');
      this.tools = parsedTools.data;
      this.state = 'connected';
      log('info', 'chrome_devtools_mcp.connected', {
        mode,
        toolCount: this.tools.length,
      });
      return this.getStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (generation === this.generation) {
        this.state = 'error';
        this.lastError = message;
        await this.stopProcess();
      }
      log('error', 'chrome_devtools_mcp.connect_failed', { mode, error: message });
      throw new Error(message);
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.state !== 'connected') {
      throw new Error('Chrome DevTools MCP is not connected. Select a Chrome provider in Settings first.');
    }
    const tool = this.tools.find((candidate) => `${TOOL_PREFIX}${candidate.name}` === name);
    if (!tool) throw new Error(`Chrome DevTools MCP tool "${name}" was not discovered.`);
    const result = await this.request('tools/call', { name: tool.name, arguments: args });
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw new Error(`Chrome DevTools MCP tool "${tool.name}" returned an invalid response.`);
    }
    return result as Record<string, unknown>;
  }

  async reconnect(): Promise<OfficialChromeMcpStatus> {
    if (this.selectedProvider === 'atlas-managed') return this.getStatus();
    const mode = this.selectedProvider;
    await this.stop();
    return this.select(mode);
  }

  private attachProcess(child: ChildProcessWithoutNullStreams, generation: number): void {
    child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      let newline = this.buffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line) this.handleLine(line);
        newline = this.buffer.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) log('debug', 'chrome_devtools_mcp.stderr', { message: text.slice(-2000) });
    });
    child.on('error', (error) => {
      if (generation !== this.generation) return;
      this.lastError = error.message;
      this.state = 'error';
      this.rejectPending(error);
    });
    child.on('exit', (code, signal) => {
      if (generation !== this.generation) return;
      const message = `Chrome DevTools MCP exited (${signal || code || 'unknown'}).`;
      if (this.state === 'connecting' || this.state === 'connected') {
        this.lastError = message;
        this.state = 'error';
      }
      this.process = null;
      this.tools = [];
      this.rejectPending(new Error(message));
    });
  }

  private handleLine(line: string): void {
    let response: JsonRpcResponse;
    try {
      response = JSON.parse(line) as JsonRpcResponse;
    } catch {
      log('warn', 'chrome_devtools_mcp.invalid_stdout', { preview: line.slice(0, 300) });
      return;
    }
    if (typeof response.id !== 'number') return;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    if (response.error) {
      pending.reject(new Error(response.error.message || 'Chrome DevTools MCP request failed.'));
    } else {
      pending.resolve(response.result);
    }
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const child = this.process;
    if (!child || child.killed || !child.stdin.writable) {
      return Promise.reject(new Error('Chrome DevTools MCP process is not available.'));
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome DevTools MCP request timed out: ${method}`));
      }, TOOL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  private notify(method: string): void {
    const child = this.process;
    if (!child || child.killed || !child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  private rejectPending(error: Error): void {
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(error);
      this.pending.delete(id);
    }
  }

  private async stop(): Promise<void> {
    this.generation += 1;
    this.state = 'disconnected';
    this.tools = [];
    this.buffer = '';
    this.rejectPending(new Error('Chrome DevTools MCP connection closed.'));
    await this.stopProcess();
  }

  private async stopProcess(): Promise<void> {
    const child = this.process;
    this.process = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
}

const provider = new OfficialChromeMcpProvider();

export const CHROME_DEVTOOLS_TOOL_PREFIX = TOOL_PREFIX;
export const officialChromeMcp = provider;
