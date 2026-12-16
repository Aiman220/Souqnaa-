import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { TaxMath } from '../../tax/tax.math';

export interface ActiveCampaignItemOffer {
  campaignProductId: string;
  campaignId: string;
  campaignSlug: string;
  campaignName: string;
  campaignNameAr: string;
  campaignNameEn: string;
  campaignType: string;
  campaignPriority: number;
  campaignStartAt: string;
  campaignEndAt: string;
  variantId: string | null;
  originalPrice: number;
  campaignPrice: number;
  discountPercent: number;
  campaignStock: number;
  availableStock: number;
  soldStock: number;
  purchaseLimit: number;
}

export interface ResolvedProductCampaignPricing {
  productOffer: ActiveCampaignItemOffer | null;
  variantOffers: Map<string, ActiveCampaignItemOffer>;
}

interface RawCampaignProductRecord {
  id: string;
  campaignId: string;
  productId: string;
  variantId: string | null;
  status: string;
  originalPrice: Prisma.Decimal;
  campaignPrice: Prisma.Decimal;
  discountPercent: Prisma.Decimal;
  campaignStock: number;
  reservedStock: number;
  soldStock: number;
  purchaseLimit: number;
  campaign: {
    id: string;
    slug: string;
    name: string;
    nameAr: string | null;
    nameEn: string | null;
    campaignType: string;
    status: string;
    priority: number;
    startAt: Date;
    endAt: Date;
  };
}

class CampaignPricingService {
  private isPreferred(cp: RawCampaignProductRecord, preferredCampaignId?: string | null): boolean {
    if (!preferredCampaignId) return false;
    const pref = preferredCampaignId.trim();
    if (!pref) return false;
    return cp.campaignId === pref || cp.campaign.slug === pref;
  }

  private sortCandidates(
    candidates: RawCampaignProductRecord[],
    preferredCampaignId?: string | null
  ): RawCampaignProductRecord[] {
    return [...candidates].sort((a, b) => {
      const aPref = this.isPreferred(a, preferredCampaignId) ? 1 : 0;
      const bPref = this.isPreferred(b, preferredCampaignId) ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;

      if (a.campaign.priority !== b.campaign.priority) {
        return b.campaign.priority - a.campaign.priority;
      }

      const priceCmp = TaxMath.toDecimal(a.campaignPrice).cmp(TaxMath.toDecimal(b.campaignPrice));
      if (priceCmp !== 0) return priceCmp;

      const startDiff = b.campaign.startAt.getTime() - a.campaign.startAt.getTime();
      if (startDiff !== 0) return startDiff;

      return a.id.localeCompare(b.id);
    });
  }

  private buildOffer(
    cp: RawCampaignProductRecord,
    basePriceInput: any,
    variantId: string | null,
    requestedQty?: number
  ): ActiveCampaignItemOffer | null {
    const availableStock = Math.max(0, cp.campaignStock - cp.reservedStock - cp.soldStock);
    if (availableStock <= 0) return null;
    if (requestedQty !== undefined && requestedQty > availableStock) return null;

    const basePriceDec = TaxMath.toDecimal(basePriceInput);
    const campaignPriceDec = TaxMath.toDecimal(cp.campaignPrice);
    if (campaignPriceDec.lte(0) || basePriceDec.lte(0) || campaignPriceDec.gte(basePriceDec)) {
      return null;
    }

    const effectiveOriginalDec = basePriceDec;

    const discountPercent = TaxMath.toNumber(
      effectiveOriginalDec.minus(campaignPriceDec).div(effectiveOriginalDec).mul(100),
      1
    );

    return {
      campaignProductId: cp.id,
      campaignId: cp.campaignId,
      campaignSlug: cp.campaign.slug,
      campaignName: cp.campaign.nameAr || cp.campaign.name,
      campaignNameAr: cp.campaign.nameAr || cp.campaign.name,
      campaignNameEn: cp.campaign.nameEn || cp.campaign.name,
      campaignType: cp.campaign.campaignType,
      campaignPriority: cp.campaign.priority,
      campaignStartAt: cp.campaign.startAt.toISOString(),
      campaignEndAt: cp.campaign.endAt.toISOString(),
      variantId,
      originalPrice: TaxMath.toNumber(effectiveOriginalDec),
      campaignPrice: TaxMath.toNumber(campaignPriceDec),
      discountPercent,
      campaignStock: cp.campaignStock,
      availableStock,
      soldStock: cp.soldStock,
      purchaseLimit: cp.purchaseLimit,
    };
  }

  private async fetchActiveRecords(
    productIds: string[],
    now: Date
  ): Promise<Map<string, RawCampaignProductRecord[]>> {
    const result = new Map<string, RawCampaignProductRecord[]>();
    const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
    if (uniqueIds.length === 0) return result;

    const records = await prisma.campaignProduct.findMany({
      where: {
        productId: { in: uniqueIds },
        status: { in: ['APPROVED', 'ACTIVE'] },
        campaign: {
          status: 'ACTIVE',
          startAt: { lte: now },
          endAt: { gt: now },
        },
      },
      include: {
        campaign: {
          select: {
            id: true,
            slug: true,
            name: true,
            nameAr: true,
            nameEn: true,
            campaignType: true,
            status: true,
            priority: true,
            startAt: true,
            endAt: true,
          },
        },
      },
    });

    for (const rec of records) {
      if (rec.campaignStock - rec.reservedStock - rec.soldStock <= 0) continue;
      const list = result.get(rec.productId) || [];
      list.push(rec as unknown as RawCampaignProductRecord);
      result.set(rec.productId, list);
    }

    return result;
  }

  async resolveActiveOffersForProducts(
    products: Array<{
      id: string;
      price: any;
      isFlashSale?: boolean;
      variants?: Array<{ id: string; price: any }>;
    }>,
    options?: { preferredCampaignId?: string | null; now?: Date }
  ): Promise<Map<string, ResolvedProductCampaignPricing>> {
    const out = new Map<string, ResolvedProductCampaignPricing>();
    if (!Array.isArray(products) || products.length === 0) return out;

    const now = options?.now ?? new Date();
    const byProduct = await this.fetchActiveRecords(
      products.map((p) => p.id),
      now
    );
    if (byProduct.size === 0) return out;

    for (const product of products) {
      const records = byProduct.get(product.id);
      if (!records || records.length === 0) continue;

      const sorted = this.sortCandidates(records, options?.preferredCampaignId);
      const productLevelCandidates = sorted.filter((r) => !r.variantId || r.variantId.trim() === '');

      let productOffer: ActiveCampaignItemOffer | null = null;
      for (const cp of productLevelCandidates) {
        const offer = this.buildOffer(cp, product.price, null);
        if (offer) {
          productOffer = offer;
          break;
        }
      }

      // If no product-level offer exists, allow variant-specific offer to surface when product has no variants selected
      if (!productOffer && (!Array.isArray(product.variants) || product.variants.length === 0)) {
        for (const cp of sorted) {
          const offer = this.buildOffer(cp, product.price, null);
          if (offer) {
            productOffer = offer;
            break;
          }
        }
      }

      const variantOffers = new Map<string, ActiveCampaignItemOffer>();
      if (Array.isArray(product.variants) && product.variants.length > 0) {
        for (const v of product.variants) {
          const exactCandidates = sorted.filter((r) => r.variantId === v.id);
          let matched: ActiveCampaignItemOffer | null = null;

          for (const cp of exactCandidates) {
            const offer = this.buildOffer(cp, v.price, v.id);
            if (offer) {
              matched = offer;
              break;
            }
          }

          if (!matched) {
            for (const cp of productLevelCandidates) {
              const offer = this.buildOffer(cp, v.price, v.id);
              if (offer) {
                matched = offer;
                break;
              }
            }
          }

          if (matched) {
            variantOffers.set(v.id, matched);
          }
        }
      }

      // If the product has variants and no product-level offer, fallback to the lowest active variant offer for listing display
      if (!productOffer && variantOffers.size > 0) {
        const firstBest = Array.from(variantOffers.values()).sort(
          (a, b) => a.campaignPrice - b.campaignPrice
        )[0];
        if (firstBest) {
          productOffer = firstBest;
        }
      }

      if (productOffer || variantOffers.size > 0) {
        out.set(product.id, { productOffer, variantOffers });
      }
    }

    return out;
  }

  async resolveActiveOfferForProductItem(
    productId: string,
    variantId: string | null | undefined,
    basePrice: any,
    options?: { preferredCampaignId?: string | null; quantity?: number; now?: Date }
  ): Promise<ActiveCampaignItemOffer | null> {
    if (!productId) return null;
    const now = options?.now ?? new Date();
    const byProduct = await this.fetchActiveRecords([productId], now);
    const records = byProduct.get(productId);
    if (!records || records.length === 0) return null;

    const sorted = this.sortCandidates(records, options?.preferredCampaignId);
    const cleanVariantId = variantId && variantId.trim().length > 0 ? variantId.trim() : null;

    if (cleanVariantId) {
      const exactCandidates = sorted.filter((r) => r.variantId === cleanVariantId);
      for (const cp of exactCandidates) {
        const offer = this.buildOffer(cp, basePrice, cleanVariantId, options?.quantity);
        if (offer) return offer;
      }
    }

    const productLevelCandidates = sorted.filter((r) => !r.variantId || r.variantId.trim() === '');
    for (const cp of productLevelCandidates) {
      const offer = this.buildOffer(cp, basePrice, cleanVariantId, options?.quantity);
      if (offer) return offer;
    }

    return null;
  }

  applyCampaignPricingToFormattedProduct(
    formatted: any,
    resolved: ResolvedProductCampaignPricing | undefined
  ): any {
    if (!formatted || !resolved) return formatted;
    if (formatted.isFlashSale) return formatted;

    const prodOffer = resolved.productOffer;
    let variants = formatted.variants;

    if (Array.isArray(variants) && variants.length > 0 && resolved.variantOffers.size > 0) {
      variants = variants.map((v: any) => {
        const vOffer = resolved.variantOffers.get(String(v.id || ''));
        if (!vOffer) return v;
        return {
          ...v,
          price: vOffer.campaignPrice,
          compareAtPrice: vOffer.originalPrice,
          originalPrice: vOffer.originalPrice,
          discountPercent: vOffer.discountPercent,
          campaignPrice: vOffer.campaignPrice,
          campaignProductId: vOffer.campaignProductId,
          campaignId: vOffer.campaignId,
          isCampaignOffer: true,
        };
      });
    }

    if (!prodOffer) {
      return { ...formatted, variants };
    }

    return {
      ...formatted,
      price: prodOffer.campaignPrice,
      compareAtPrice: prodOffer.originalPrice,
      originalPrice: prodOffer.originalPrice,
      discountPercent: prodOffer.discountPercent,
      isCampaignOffer: true,
      campaignProductId: prodOffer.campaignProductId,
      campaignId: prodOffer.campaignId,
      campaignSlug: prodOffer.campaignSlug,
      campaignName: prodOffer.campaignName,
      campaignNameAr: prodOffer.campaignNameAr,
      campaignNameEn: prodOffer.campaignNameEn,
      campaignEndsAt: prodOffer.campaignEndAt,
      campaignPrice: prodOffer.campaignPrice,
      campaignOriginalPrice: prodOffer.originalPrice,
      campaignAvailableStock: prodOffer.availableStock,
      campaignPurchaseLimit: prodOffer.purchaseLimit,
      campaignStock: prodOffer.campaignStock,
      campaignSoldStock: prodOffer.soldStock,
      variants,
    };
  }

  /**
   * Optimistically checks and increments soldStock for a direct campaign checkout inside a DB transaction.
   * Returns true if committed successfully, false if concurrent stock exhaustion occurred.
   */
  async commitDirectCampaignSale(
    tx: Prisma.TransactionClient,
    campaignProductId: string,
    quantity: number
  ): Promise<boolean> {
    if (quantity <= 0) return false;
    const cp = await tx.campaignProduct.findUnique({
      where: { id: campaignProductId },
      select: {
        id: true,
        status: true,
        campaignStock: true,
        reservedStock: true,
        soldStock: true,
      },
    });
    if (!cp || (cp.status !== 'APPROVED' && cp.status !== 'ACTIVE')) return false;
    const available = cp.campaignStock - cp.reservedStock - cp.soldStock;
    if (available < quantity) return false;

    const newSold = cp.soldStock + quantity;
    const updated = await tx.campaignProduct.updateMany({
      where: {
        id: cp.id,
        status: cp.status,
        soldStock: cp.soldStock,
        reservedStock: cp.reservedStock,
      },
      data: {
        soldStock: newSold,
        ...(newSold + cp.reservedStock >= cp.campaignStock ? { status: 'SOLD_OUT' } : {}),
      },
    });

    return updated.count === 1;
  }
}

export const campaignPricingService = new CampaignPricingService();
