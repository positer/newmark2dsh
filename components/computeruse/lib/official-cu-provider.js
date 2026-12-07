export const OFFICIAL_CU_PROVIDER = 'dsh-cua';

/** Older hosts may have no registry; a registry without a provider is inactive. */
export function officialCuActive(ctx) {
  return ctx.get?.('computerUse')?.providerName === OFFICIAL_CU_PROVIDER;
}
