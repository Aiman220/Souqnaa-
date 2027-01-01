export function buildActiveProductWhere(
  serviceableStoreIds?: string[],
  excludeStoreIds?: string[]
): Record<string, any> {
  const storeFilter: Record<string, any> = { isActive: true };
  if (serviceableStoreIds) {
    storeFilter.id = { in: serviceableStoreIds };
  }
  if (excludeStoreIds && excludeStoreIds.length > 0) {
    storeFilter.id = storeFilter.id
      ? { ...storeFilter.id, notIn: excludeStoreIds }
      : { notIn: excludeStoreIds };
  }
  return {
    isActive: true,
    isSuspended: false,
    store: storeFilter,
    OR: [
      { inventory: { quantity: { gt: 0 } } },
      { variants: { some: { stockQuantity: { gt: 0 } } } },
    ],
  };
}

export function getAvailableProductStock(p: any): number {
  if (!p) return 0;
  if (p.inventory && typeof p.inventory.quantity === 'number') {
    const net = Math.max(0, p.inventory.quantity - (p.inventory.reserved || 0));
    if (net > 0) return net;
  }
  if (Array.isArray(p.variants) && p.variants.length > 0) {
    return p.variants.reduce(
      (sum: number, v: any) =>
        v?.isActive === false
          ? sum
          : sum + Math.max(0, Number(v?.stockQuantity ?? v?.stock ?? 0)),
      0
    );
  }
  if (typeof p.stock === 'number') {
    return Math.max(0, p.stock);
  }
  return 0;
}

export function isProductAvailable(
  p: any,
  allowedStoreIds?: Set<string> | null,
  excludedStoreIds?: Set<string> | null
): boolean {
  if (!p || !p.isActive || p.isSuspended) return false;
  if (p.store && p.store.isActive === false) return false;
  const sId = p.storeId || p.store?.id;
  if (excludedStoreIds && excludedStoreIds.size > 0 && sId && excludedStoreIds.has(sId)) {
    return false;
  }
  if (allowedStoreIds) {
    if (!sId || !allowedStoreIds.has(sId)) return false;
  }
  return getAvailableProductStock(p) > 0;
}

export const RECOMMENDATION_PRODUCT_INCLUDE = {
  store: true,
  category: true,
  brand: true,
  images: { orderBy: { sortOrder: 'asc' as const } },
  inventory: true,
  variants: true,
  ratingSummary: true,
};
