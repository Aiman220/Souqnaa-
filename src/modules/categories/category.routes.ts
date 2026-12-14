import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/auth.middleware';
import { requireAdmin } from '../../middleware/rbac.middleware';
import { storefrontLimiter } from '../../middleware/rate-limiter.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { invalidateHomeFeedCache } from '../home/home.routes';
import { SocketService } from '../../services/websocket/socket.service';

export function isOtherCategoryRecord(
  cat?: { slug?: string | null; nameEn?: string | null; nameAr?: string | null } | null
): boolean {
  if (!cat) return false;
  const slug = (cat.slug || '').trim().toLowerCase();
  const nameEn = (cat.nameEn || '').trim().toLowerCase();
  const nameAr = (cat.nameAr || '').trim();
  return (
    slug === 'other' ||
    slug.startsWith('other-') ||
    slug.endsWith('-other') ||
    nameEn === 'other' ||
    nameAr === 'أخرى' ||
    nameAr === 'اخرى'
  );
}

export async function broadcastCategoryUpdate(): Promise<void> {
  try {
    await invalidateHomeFeedCache();
    SocketService.get()?.emitGlobal('categories:updated', { timestamp: new Date().toISOString() });
    SocketService.get()?.emitGlobal('catalog:updated', { type: 'CATEGORY', timestamp: new Date().toISOString() });
  } catch (err) {
    console.warn('[Categories] Error broadcasting category update:', err);
  }
}

const router = Router();

router.get('/', storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rootOnly = req.query.rootOnly === 'true';
    const categories = await prisma.category.findMany({
      where: {
        isActive: true,
        ...(rootOnly ? { parentId: null } : {}),
      },
      include: {
        children: { where: { isActive: true } },
      },
      orderBy: { sortOrder: 'asc' },
    });
    ResponseUtil.success(res, categories);
  } catch (error) {
    next(error);
  }
});

router.get('/brands/all', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const brands = await prisma.brand.findMany({
      orderBy: { nameAr: 'asc' },
    });
    ResponseUtil.success(res, brands);
  } catch (error) {
    next(error);
  }
});

// Admin Review & Moderation of Seller-Submitted "Other" Product Types
router.get('/admin/other-submissions', authenticate, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const products = await prisma.product.findMany({
      where: {
        otherProductType: { not: null },
      },
      select: {
        id: true,
        nameAr: true,
        nameEn: true,
        otherProductType: true,
        categoryId: true,
        category: {
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            slug: true,
            parentId: true,
            parent: {
              select: {
                id: true,
                nameAr: true,
                nameEn: true,
                slug: true,
              },
            },
          },
        },
        store: {
          select: {
            id: true,
            name: true,
          },
        },
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Group submissions by trimmed otherProductType and parent category for easy promotion
    const validProducts = products.filter((p) => (p.otherProductType || '').trim().length > 0);
    const groupedMap = new Map<
      string,
      {
        otherProductType: string;
        parentCategoryId: string;
        parentCategoryNameAr: string;
        parentCategoryNameEn: string;
        category: any;
        count: number;
        products: any[];
        sampleProducts: any[];
      }
    >();
    for (const p of validProducts) {
      const trimmedType = (p.otherProductType || '').trim();
      const typeKey = trimmedType.toLowerCase();
      const parentCategory = p.category?.parent || p.category;
      const parentId = parentCategory?.id || p.categoryId;
      const groupKey = `${parentId}::${typeKey}`;

      if (!groupedMap.has(groupKey)) {
        const samples: any[] = [];
        groupedMap.set(groupKey, {
          otherProductType: trimmedType,
          parentCategoryId: parentId,
          parentCategoryNameAr: parentCategory?.nameAr || '',
          parentCategoryNameEn: parentCategory?.nameEn || '',
          category: parentCategory,
          count: 0,
          products: samples,
          sampleProducts: samples,
        });
      }
      const entry = groupedMap.get(groupKey)!;
      entry.count++;
      if (entry.sampleProducts.length < 5) {
        entry.sampleProducts.push({
          id: p.id,
          nameAr: p.nameAr,
          nameEn: p.nameEn,
          storeName: p.store?.name,
        });
      }
    }

    ResponseUtil.success(res, {
      totalSubmissions: validProducts.length,
      groupedSubmissions: Array.from(groupedMap.values()),
      submissions: validProducts,
    });
  } catch (error) {
    next(error);
  }
});

// Admin promote an "Other" entry into an official subcategory (or root category) and migrate products
router.post('/admin/promote-other', authenticate, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      parentId,
      parentCategoryId,
      sourceParentId,
      otherProductType,
      nameAr,
      nameEn,
      slug,
      icon,
    } = req.body;

    const normalizedType = String(otherProductType || '').trim();
    const trimmedNameAr = String(nameAr || '').trim();
    const trimmedNameEn = String(nameEn || '').trim();
    const rawTargetParentId = parentId !== undefined ? parentId : parentCategoryId;

    if (rawTargetParentId === undefined || !normalizedType || !trimmedNameAr || !trimmedNameEn) {
      throw new AppError('يرجى تقديم جميع البيانات المطلوبة لترقية نوع المنتج', 400);
    }

    const finalParentId =
      rawTargetParentId === null || String(rawTargetParentId).trim() === ''
        ? null
        : String(rawTargetParentId).trim();

    if (finalParentId) {
      const parent = await prisma.category.findUnique({ where: { id: finalParentId } });
      if (!parent) throw new AppError('القسم الرئيسي غير موجود', 404);
    }

    const explicitSlug = slug
      ? String(slug)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '')
      : '';

    let generatedSlug: string;
    if (explicitSlug) {
      const existingSlug = await prisma.category.findUnique({ where: { slug: explicitSlug } });
      if (existingSlug) throw new AppError('الرابط الفريد (Slug) مستخدم بالفعل', 400);
      generatedSlug = explicitSlug;
    } else {
      const baseSlug = trimmedNameEn
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const candidate = baseSlug || `subcat-${Date.now().toString(36)}`;
      const existingSlug = await prisma.category.findUnique({ where: { slug: candidate } });
      generatedSlug = existingSlug ? `${candidate}-${Date.now().toString(36).slice(-4)}` : candidate;
    }

    const effectiveSourceParentId =
      sourceParentId !== undefined
        ? (sourceParentId ? String(sourceParentId).trim() : null)
        : finalParentId;

    const result = await prisma.$transaction(async (tx) => {
      // 1. Create official category / subcategory
      const newSubcategory = await tx.category.create({
        data: {
          nameAr: trimmedNameAr,
          nameEn: trimmedNameEn,
          slug: generatedSlug,
          icon: icon || 'category_rounded',
          parentId: finalParentId,
          sortOrder: 50,
          isActive: true,
        },
      });

      // 2. Reassign products matching this otherProductType (trimmed, case-insensitive) and clear otherProductType
      const candidateProducts = await tx.product.findMany({
        where: {
          otherProductType: { not: null },
          ...(effectiveSourceParentId
            ? {
                OR: [
                  { categoryId: effectiveSourceParentId },
                  { category: { parentId: effectiveSourceParentId } },
                ],
              }
            : {}),
        },
        select: { id: true, otherProductType: true },
      });

      const normalizedLower = normalizedType.toLowerCase();
      const matchingIds = candidateProducts
        .filter((p) => (p.otherProductType || '').trim().toLowerCase() === normalizedLower)
        .map((p) => p.id);

      let migratedProductsCount = 0;
      if (matchingIds.length > 0) {
        const updateResult = await tx.product.updateMany({
          where: { id: { in: matchingIds } },
          data: {
            categoryId: newSubcategory.id,
            otherProductType: null,
          },
        });
        migratedProductsCount = updateResult.count;
      }

      return { newSubcategory, migratedProductsCount };
    });

    await broadcastCategoryUpdate();
    ResponseUtil.created(res, result, 'تم ترقية نوع المنتج إلى قسم رسمي بنجاح وتحديث المنتجات المرتبطة');
  } catch (error) {
    next(error);
  }
});

// Admin reclassify products with a specific "Other" type to an existing category
router.post('/admin/reclassify-other', authenticate, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { targetCategoryId, otherProductType, parentId, parentCategoryId } = req.body;
    const normalizedType = String(otherProductType || '').trim();
    if (!targetCategoryId || !normalizedType) {
      throw new AppError('يرجى تحديد التصنيف المستهدف ونوع المنتج', 400);
    }

    const target = await prisma.category.findUnique({ where: { id: String(targetCategoryId) } });
    if (!target) throw new AppError('التصنيف المستهدف غير موجود', 404);

    const effectiveParentId =
      parentId !== undefined ? parentId : parentCategoryId;
    const trimmedParentId =
      effectiveParentId && String(effectiveParentId).trim() !== ''
        ? String(effectiveParentId).trim()
        : null;

    const candidateProducts = await prisma.product.findMany({
      where: {
        otherProductType: { not: null },
        ...(trimmedParentId
          ? {
              OR: [
                { categoryId: trimmedParentId },
                { category: { parentId: trimmedParentId } },
              ],
            }
          : {}),
      },
      select: { id: true, otherProductType: true },
    });

    const normalizedLower = normalizedType.toLowerCase();
    const matchingIds = candidateProducts
      .filter((p) => (p.otherProductType || '').trim().toLowerCase() === normalizedLower)
      .map((p) => p.id);

    let migratedProductsCount = 0;
    if (matchingIds.length > 0) {
      const updateResult = await prisma.product.updateMany({
        where: { id: { in: matchingIds } },
        data: {
          categoryId: target.id,
          ...(isOtherCategoryRecord(target) ? {} : { otherProductType: null }),
        },
      });
      migratedProductsCount = updateResult.count;
    }

    await broadcastCategoryUpdate();
    ResponseUtil.success(res, { migratedProductsCount }, 'تم إعادة تصنيف المنتجات بنجاح');
  } catch (error) {
    next(error);
  }
});

router.get('/:id', storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const category = await prisma.category.findFirst({
      where: {
        OR: [{ id }, { slug: id }],
        isActive: true,
      },
      include: {
        children: { where: { isActive: true } },
        parent: true,
      },
    });
    if (!category) throw new AppError('Category not found', 404);
    ResponseUtil.success(res, category);
  } catch (error) {
    next(error);
  }
});

router.post('/', authenticate, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { nameAr, nameEn, slug, icon, image, parentId, sortOrder } = req.body;
    const category = await prisma.category.create({
      data: {
        nameAr,
        nameEn,
        slug: slug || nameEn.toLowerCase().replace(/[\s\W-]+/g, '-'),
        icon,
        image,
        parentId,
        sortOrder: sortOrder || 0,
      },
    });
    await broadcastCategoryUpdate();
    ResponseUtil.created(res, category, 'Category created');
  } catch (error) {
    next(error);
  }
});

router.put('/:id', authenticate, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const category = await prisma.category.update({
      where: { id },
      data: req.body,
    });
    await broadcastCategoryUpdate();
    ResponseUtil.success(res, category, 'Category updated');
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', authenticate, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    await prisma.category.delete({ where: { id } });
    await broadcastCategoryUpdate();
    ResponseUtil.success(res, null, 'Category deleted');
  } catch (error) {
    next(error);
  }
});

export const categoryRoutes = router;
