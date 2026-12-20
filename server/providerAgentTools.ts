import type { McpToolDefinition } from '../shared/types.ts';
import { CHROME_DEVTOOLS_TOOL_PREFIX } from './officialChromeMcp.ts';

const AGENT_TOOL_NAME = /(navigate|click|fill|type|press|scroll|hover|select|snapshot|screenshot|wait|page)/i;
const UNSAFE_AGENT_TOOL_NAME = /(evaluate|javascript|file|upload|download|auth|cookie|profile|install|delete|remove|close)/i;

export function getAgentChromeTools(tools: McpToolDefinition[]): McpToolDefinition[] {
  return tools.filter((tool) => {
    if (!tool.name.startsWith(CHROME_DEVTOOLS_TOOL_PREFIX)) return false;
    const name = tool.name.slice(CHROME_DEVTOOLS_TOOL_PREFIX.length);
    return AGENT_TOOL_NAME.test(name) && !UNSAFE_AGENT_TOOL_NAME.test(name);
  });
}

export function findSnapshotTool(tools: McpToolDefinition[]): McpToolDefinition | undefined {
  const candidates = getAgentChromeTools(tools).filter((tool) =>
    /\bsnapshot\b|dom inspection|inspect.*dom/i.test(`${tool.name} ${tool.description}`),
  );
  return candidates.sort((a, b) => {
    const aExact = /snapshot/i.test(a.name) ? 0 : 1;
    const bExact = /snapshot/i.test(b.name) ? 0 : 1;
    return aExact - bExact;
  })[0];
}

export function findPageListTool(tools: McpToolDefinition[]): McpToolDefinition | undefined {
  return getAgentChromeTools(tools).find((tool) =>
    /^(chrome_devtools_)?(list|inspect|show).*pages?$/i.test(tool.name) ||
    /list.*browser pages|list.*open pages/i.test(tool.description),
  );
}

export function findActivePage(result: unknown): { pageId: string; url?: string } | null {
  const candidates: Array<{ pageId: string; url?: string; active: boolean }> = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 8 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        visit(JSON.parse(trimmed), depth + 1);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.pageId === 'string' && record.pageId) {
      candidates.push({
        pageId: record.pageId,
        url: typeof record.url === 'string' ? record.url : undefined,
        active: record.active === true || record.isActive === true,
      });
    }
    for (const item of Object.values(record)) visit(item, depth + 1);
  };
  visit(result, 0);
  const unique = [...new Map(candidates.map((candidate) => [candidate.pageId, candidate])).values()];
  const selected = unique.find((candidate) => candidate.active) || (unique.length === 1 ? unique[0] : null);
  return selected ? { pageId: selected.pageId, url: selected.url } : null;
}

export function createSnapshotArguments(
  tool: McpToolDefinition,
  pageId: string | null,
): Record<string, unknown> {
  const required = tool.inputSchema.required || [];
  const properties = tool.inputSchema.properties;
  const requiredPageId = required.includes('pageId');
  if (requiredPageId && !pageId) throw new Error('The discovered snapshot tool requires a pageId, but no open page was reported.');
  const unsupported = required.filter((name) => name !== 'pageId');
  if (unsupported.length) {
    throw new Error(`The discovered snapshot tool requires unsupported inputs: ${unsupported.join(', ')}.`);
  }
  if (properties?.pageId && pageId) return { pageId };
  if (requiredPageId) throw new Error('The discovered snapshot tool requires a pageId input that is not present in its schema.');
  return {};
}

export function getToolRequiredInputs(tool: McpToolDefinition): string[] {
  return [...(tool.inputSchema.required || [])];
}
