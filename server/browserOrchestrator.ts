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
      return result;
    } catch (error) {
      return failed('PROVIDER_CREATE_FAILED', error instanceof Error ? error.message : 'Could not create browser session.', true);
    }
  }

  async closeSession(principal: BrowserPrincipal, sessionId: string, providerId?: BrowserProviderId) {
    const provider = this.resolve(providerId);
    return provider
      ? provider.closeSession(principal, sessionId)
      : failed('PROVIDER_UNAVAILABLE', 'The selected browser provider is not registered.');
  }

  async execute(principal: BrowserPrincipal, sessionId: string, action: ProviderAction, providerId?: BrowserProviderId, tabId?: string) {
    const provider = this.resolve(providerId);
    return provider
      ? provider.execute(principal, sessionId, tabId, action)
      : failed('PROVIDER_UNAVAILABLE', 'The selected browser provider is not registered.');
  }
}
