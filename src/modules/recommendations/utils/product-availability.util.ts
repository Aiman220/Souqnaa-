export function buildActiveProductWhere(serviceableStoreIds?: string[]): Record<string, any> {
  return {
    isActive: true,
    isSuspended: false,
    store: {
      isActive: true,
      ...(serviceableStoreIds ? { id: { in: serviceableStoreIds } } : {}),
    },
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
      (sum: number, v: any) => sum + Math.max(0, Number(v?.stockQuantity ?? v?.stock ?? 0)),
      0
    );
  }
  if (typeof p.stock === 'number') {
    return Math.max(0, p.stock);
  }
  return 0;
}

export function isProductAvailable(p: any, allowedStoreIds?: Set<string> | null): boolean {
  if (!p || !p.isActive || p.isSuspended) return false;
  if (p.store && p.store.isActive === false) return false;
  if (allowedStoreIds) {
    const sId = p.storeId || p.store?.id;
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
