import net from 'node:net';
import { lookup } from 'node:dns/promises';
import path from 'node:path';
import type { SearchEngine } from '../shared/types.ts';

const SEARCH_URLS: Record<SearchEngine, string> = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  brave: 'https://search.brave.com/search?q=',
};

export const INTERNAL_PAGES: Record<string, string> = {
  'atlas://newtab': 'atlas://newtab',
  'atlas://test-lab': '/sandbox/lab',
  'atlas://settings': 'atlas://settings',
  'atlas://mcp': 'atlas://mcp',
};

export function isLoopbackAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^::ffff:/, '');
  return normalized === '::1' || normalized === '127.0.0.1' || /^127\\./.test(normalized);
}

export function isAllowedBrowserSocketOrigin(origin: string | undefined, requestHost: string): boolean {
  if (!origin) return true; // Native desktop clients may omit Origin; socket address is checked separately.
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase();
    const isLoopbackHost = hostname === 'localhost' || hostname === '::1' || /^127\\./.test(hostname);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      isLoopbackHost && parsed.host.toLowerCase() === requestHost.toLowerCase();
  } catch {
    return false;
  }
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  '0.0.0.0',
]);

export function isBlockedIpAddress(rawAddress: string): boolean {
  const hostname = rawAddress.toLowerCase().replace(/^\\[|\\]$/g, '').split('%', 1)[0];
  const family = net.isIP(hostname);
  if (family === 4) {
    const [a, b, c, d] = hostname.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 255 && b === 255 && c === 255 && d === 255);
  }
  if (family === 6) {
    if (hostname.startsWith('::ffff:')) return true;
    const first = Number.parseInt(hostname.split(':')[0] || '0', 16);
    return first < 0x2000 || first > 0x3fff ||
      first === 0x2001 && (hostname.startsWith('2001:db8:') || hostname.startsWith('2001:0:')) ||
      first === 0x2002 || first === 0x3fff ||
      hostname.startsWith('fc') || hostname.startsWith('fd') ||
      hostname.startsWith('fe8') || hostname.startsWith('fe9') ||
      hostname.startsWith('fea') || hostname.startsWith('feb') ||
      hostname.startsWith('ff');
  }
  return true;
}

function isPrivateIp(hostname: string): boolean {
  return net.isIP(hostname) !== 0 && isBlockedIpAddress(hostname);
}

/**
 * Validate every HTTP(S) request, not just the address-bar URL. This catches
 * redirects and subresources whose DNS records resolve to private/reserved IPs.
 * DNS is checked before Chromium resolves the request; it is not DNS pinning.
 */
export async function isSafePublicHttpUrl(rawUrl: string, localOrigin: string): Promise<boolean> {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  try {
    const local = new URL(localOrigin);
    if (url.origin === local.origin && url.pathname.startsWith('/sandbox/')) return true;
  } catch { /* invalid local origin */ }
  const host = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || BLOCKED_METADATA_HOSTS.has(host)) return false;
  if (net.isIP(host)) return !isBlockedIpAddress(host);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const addresses = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timed out')), 4000);
      }),
    ]);
    return addresses.length > 0 && addresses.every(({ address }) => !isBlockedIpAddress(address));
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function resolveNavigationInput(
  rawInput: string,
  searchEngine: SearchEngine,
  localOrigin: string,
): { url: string; displayUrl: string; isInternal: boolean; error?: string } {
  const input = rawInput.trim();
  if (!input) {
    return { url: 'atlas://newtab', displayUrl: 'atlas://newtab', isInternal: true };
  }

  if (input === 'atlas://newtab' || input === 'about:blank') {
    return { url: 'atlas://newtab', displayUrl: 'atlas://newtab', isInternal: true };
  }

  if (input === 'atlas://test-lab' || input === 'atlas://lab') {
    return {
      url: `${localOrigin}/sandbox/lab`,
      displayUrl: 'atlas://test-lab',
      isInternal: false,
    };
  }

  // Allow safe internal sandbox routes explicitly served by this app
  if (input.startsWith('/sandbox/')) {
    const cleanPath = input.replace(/[^a-zA-Z0-9/_?=&.-]/g, '');
    return {
      url: `${localOrigin}${cleanPath}`,
      displayUrl: cleanPath === '/sandbox/lab' ? 'atlas://test-lab' : `${localOrigin}${cleanPath}`,
      isInternal: false,
    };
  }

  // Explicitly block dangerous schemes
  const lower = input.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('chrome://') ||
    lower.startsWith('devtools://')
  ) {
    return {
      url: '',
      displayUrl: input,
      isInternal: false,
      error: `Blocked unsupported URL scheme in "${input}". Only http, https, and atlas:// URLs are allowed.`,
    };
  }

  let candidate = input;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input);
  if (!hasScheme) {
    const looksLikeDomain =
      /^localhost(:\d+)?(\/.*)?$/i.test(input) ||
      /^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(:\d+)?(\/.*)?$/.test(input);
    if (looksLikeDomain && !input.includes(' ')) {
      candidate = input.toLowerCase().startsWith('localhost') ? `http://${input}` : `https://${input}`;
    } else {
      const searchUrl = `${SEARCH_URLS[searchEngine] ?? SEARCH_URLS.google}${encodeURIComponent(input)}`;
      return { url: searchUrl, displayUrl: searchUrl, isInternal: false };
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        url: '',
        displayUrl: input,
        isInternal: false,
        error: `Protocol ${parsed.protocol} is not permitted.`,
      };
    }

    const host = parsed.hostname.toLowerCase();
    // Allow our own exact local origin strictly for /sandbox/* test fixtures
    const localParsed = new URL(localOrigin);
    const isOwnSandbox =
      parsed.origin === localParsed.origin && parsed.pathname.startsWith('/sandbox/');

    if (!isOwnSandbox) {
      if (BLOCKED_METADATA_HOSTS.has(host)) {
        return {
          url: '',
          displayUrl: input,
          isInternal: false,
          error: 'Access to cloud metadata or unspecified addresses is blocked.',
        };
      }
      if (isPrivateIp(host) || host === 'localhost' || host.endsWith('.local')) {
        return {
          url: '',
          displayUrl: input,
          isInternal: false,
          error: 'Direct navigation to private or loopback network addresses is restricted.',
        };
      }
    }

    return { url: parsed.toString(), displayUrl: parsed.toString(), isInternal: false };
  } catch {
    const searchUrl = `${SEARCH_URLS[searchEngine] ?? SEARCH_URLS.google}${encodeURIComponent(input)}`;
    return { url: searchUrl, displayUrl: searchUrl, isInternal: false };
  }
}

export function safeResolveInside(baseDir: string, unsafeSegment: string): string | null {
  const sanitized = path.basename(unsafeSegment).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!sanitized || sanitized === '.' || sanitized === '..') return null;
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, sanitized);
  if (!resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

export function safeSessionId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  if (cleaned.length >= 3 && cleaned.length <= 64) return cleaned;
  return 'default';
}

const SENSITIVE_ACTION_PATTERNS = [
  /\b(buy|purchase|checkout|place order|pay now|complete payment|confirm order|subscribe now)\b/i,
  /\b(delete account|remove account|permanently delete|erase data|wipe|terminate)\b/i,
  /\b(wire transfer|send money|withdraw|deposit|transfer funds)\b/i,
  /\b(sign in|log in|submit password|change password|reset password)\b/i,
];

export function detectSensitiveAction(
  action: string,
  targetText: string,
  pageUrl: string,
  hasPasswordField: boolean,
): { sensitive: boolean; reason: string } {
  if (action === 'fill' || action === 'type') {
    if (hasPasswordField && /pass|pwd|secret|token|card|cvv|ssn/i.test(targetText)) {
      return {
        sensitive: true,
        reason: 'This action enters text into a sensitive credential or payment field.',
      };
    }
  }
  if (action === 'click' || action === 'press_key') {
    for (const pattern of SENSITIVE_ACTION_PATTERNS) {
      if (pattern.test(targetText)) {
        return {
          sensitive: true,
          reason: `Action "${targetText.slice(0, 60)}" appears to be a sensitive, financial, or irreversible operation.`,
        };
      }
    }
  }
  if (/checkout|payment|billing/i.test(pageUrl) && (action === 'click' || action === 'press_key')) {
    if (/submit|confirm|pay|order|continue/i.test(targetText)) {
      return {
        sensitive: true,
        reason: 'Submitting an action on a checkout or payment page requires explicit approval.',
      };
    }
  }
  return { sensitive: false, reason: '' };
}

export function sanitizeTextForModel(text: string): string {
  // Strip any accidental JWT/Bearer/cookie-like tokens from extracted text before passing to AI
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]{20,}/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]')
    .replace(/(api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[^\s'"]{8,}['"]?/gi, '$1=[REDACTED]')
    .slice(0, 6000);
}
