import type {
  BrowserPrincipal, BrowserProvider, BrowserProviderId, BrowserProviderRegistry,
  ProviderAction, ProviderActionResult, ProviderSession,
} from '../shared/provider-contract.ts';

function failed<T>(code: string, message: string, retryable = false): ProviderActionResult<T> {
  return { ok: false, verified: false, error: { code, message, retryable } };
}

/** Single-process orchestration boundary. It does not bridge separate deployments. */
export class BrowserOrchestrator {
  constructor(
    private readonly registry: BrowserProviderRegistry,
    private readonly defaultProvider: BrowserProviderId,
  ) {}

  private readonly sessionBindings = new Map<string, { providerId: BrowserProviderId; ownerId: string }>();

  private resolveSession(principal: BrowserPrincipal, sessionId: string, requested?: BrowserProviderId): BrowserProvider | undefined {
    const binding = this.sessionBindings.get(sessionId);
    if (!binding) return this.resolve(requested);
    if (binding.ownerId !== principal.userId || (requested && requested !== binding.providerId)) return undefined;
    return this.registry.get(binding.providerId);
  }

  private resolve(providerId?: BrowserProviderId): BrowserProvider | undefined {
    return this.registry.get(providerId ?? this.defaultProvider);
  }

  async available(principal: BrowserPrincipal): Promise<BrowserProviderId[]> {
    return this.registry.available(principal);
  }

  async createSession(
    principal: BrowserPrincipal,
    options: { startUrl?: string } = {},
    providerId?: BrowserProviderId,
  ): Promise<ProviderActionResult<ProviderSession>> {
    const provider = this.resolve(providerId);
    if (!provider) return failed('PROVIDER_UNAVAILABLE', 'The selected browser provider is not registered.');
    if (options.startUrl && !/^https?:\/\//i.test(options.startUrl)) {
      return failed('INVALID_START_URL', 'Only HTTP and HTTPS start URLs are supported.');
    }
    try {
      const capabilities = await provider.capabilities(principal);
      if (!capabilities.tabs) return failed('CAPABILITY_MISMATCH', 'The selected provider cannot manage tabs.');
      const result = await provider.createSession(principal, options);
      if (result.ok && result.result?.provider !== provider.id) {
        if (result.result?.sessionId) await provider.closeSession(principal, result.result.sessionId).catch(() => undefined);
        return failed('PROVIDER_MISMATCH', 'Provider returned a session for a different execution location.');
      }
      if (result.ok && result.result?.sessionId) this.sessionBindings.set(result.result.sessionId, { providerId: provider.id, ownerId: principal.userId });
      return result;
    } catch (error) {
      return failed('PROVIDER_CREATE_FAILED', error instanceof Error ? error.message : 'Could not create browser session.', true);
    }
  }

  async closeSession(principal: BrowserPrincipal, sessionId: string, providerId?: BrowserProviderId) {
    const provider = this.resolveSession(principal, sessionId, providerId);
    if (!provider) return failed(this.sessionBindings.has(sessionId) ? 'SESSION_PROVIDER_MISMATCH' : 'PROVIDER_UNAVAILABLE', 'The selected provider does not match this session or is not registered.');
    const result = await provider.closeSession(principal, sessionId);
    if (result.ok) this.sessionBindings.delete(sessionId);
    return result;
  }

  async execute(principal: BrowserPrincipal, sessionId: string, action: ProviderAction, providerId?: BrowserProviderId, tabId?: string) {
    const provider = this.resolveSession(principal, sessionId, providerId);
    return provider
      ? provider.execute(principal, sessionId, tabId, action)
      : failed(this.sessionBindings.has(sessionId) ? 'SESSION_PROVIDER_MISMATCH' : 'PROVIDER_UNAVAILABLE', 'The selected provider does not match this session or is not registered.');
  }
}
