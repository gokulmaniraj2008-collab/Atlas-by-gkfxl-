import type { BrowserPrincipal, BrowserProvider, BrowserProviderId, BrowserProviderRegistry } from '../shared/provider-contract.ts';

export class StaticBrowserProviderRegistry implements BrowserProviderRegistry {
  private readonly providers: Map<BrowserProviderId, BrowserProvider>;

  constructor(providers: BrowserProvider[]) {
    this.providers = new Map(providers.map((provider) => [provider.id, provider]));
  }

  get(id: BrowserProviderId): BrowserProvider | undefined {
    return this.providers.get(id);
  }

  async available(principal: BrowserPrincipal): Promise<BrowserProviderId[]> {
    const available: BrowserProviderId[] = [];
    for (const [id, provider] of this.providers) {
      try {
        await provider.capabilities(principal);
        available.push(id);
      } catch {
        // A provider that cannot report capabilities is not selectable.
      }
    }
    return available;
  }
}

/** Explicit provider selection only. Automatic routing must be layered above
 * this registry and must apply the same identity and approval policy. */
export function selectProvider(
  registry: BrowserProviderRegistry,
  principal: BrowserPrincipal,
  preferred: BrowserProviderId,
): Promise<BrowserProvider | undefined> {
  return registry.available(principal).then((available) =>
    available.includes(preferred) ? registry.get(preferred) : undefined,
  );
}
