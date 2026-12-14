import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { supportedAreasService } from '../locations/supported-areas.service';
import { cleanAddressText, containsCoordinates } from '../locations/address-sanitizer.util';
import { RemoteConfigService } from '../remote-config/remote-config.service';

const router = Router();
router.use(authenticate);

const formatAddressResponse = (addr: any) => {
  if (!addr) return addr;
  return {
    ...addr,
    country: 'اليمن',
  };
};

async function resolveOrCreateDistrict(cityId: string, districtName?: string | null) {
  const name = cleanAddressText(districtName);
  if (!name) return null;

  const existing = await prisma.district.findFirst({
    where: {
      cityId,
      OR: [
        { nameAr: { contains: name, mode: 'insensitive' } },
        { nameEn: { contains: name, mode: 'insensitive' } },
      ],
    },
  });
  if (existing) return existing;

  return prisma.district.create({
    data: {
      cityId,
      nameAr: name,
      nameEn: name,
      isActive: true,
    },
  });
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const addresses = await prisma.address.findMany({
      where: { userId: req.user!.userId },
      include: {
        city: true,
        district: true,
        neighborhood: true,
      },
      orderBy: { isDefault: 'desc' },
    });
    ResponseUtil.success(res, addresses.map(formatAddressResponse));
  } catch (error) {
    next(error);
  }
});

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      type,
      recipientName,
      recipientPhone,
      phone,
      street,
      addressLine1,
      buildingNumber,
      building,
      apartmentNumber,
      floorNumber,
      postalCode,
      cityId,
      city,
      governorate,
      districtId,
      district,
      neighborhoodId,
      latitude,
      longitude,
      isDefault,
    } = req.body;

    const rawCityInput = (city ?? governorate)?.toString().trim();
    const rawStreetInput = (street ?? addressLine1)?.toString() ?? '';

    if (containsCoordinates(rawStreetInput)) {
      throw new AppError(
        'يرجى عدم إدخال الإحداثيات في حقل اسم الشارع / المعلم البارز',
        400,
        'COORDINATES_IN_STREET_NOT_ALLOWED'
      );
    }

    const cleanedStreet = cleanAddressText(rawStreetInput);
    if (!cleanedStreet) {
      throw new AppError(
        'يرجى إدخال اسم الشارع / المعلم البارز',
        400,
        'STREET_REQUIRED'
      );
    }

    let targetCityId = cityId;
    if (!targetCityId && rawCityInput) {
      const matchedCity = await prisma.city.findFirst({
        where: {
          OR: [
            { id: rawCityInput },
            { nameAr: { contains: rawCityInput, mode: 'insensitive' } },
            { nameEn: { contains: rawCityInput, mode: 'insensitive' } },
          ],
        },
      });
      if (matchedCity) targetCityId = matchedCity.id;
    }

    if (!targetCityId && rawCityInput) {
      const areaMatch = supportedAreasService.matchSupportedArea(rawCityInput);
      if (areaMatch.isSupported && areaMatch.canonicalCityId) {
        await supportedAreasService.ensureDatabaseSync();
        const canonicalCity = await prisma.city.findUnique({ where: { id: areaMatch.canonicalCityId } });
        if (canonicalCity) targetCityId = canonicalCity.id;
      }
    }

    if (!targetCityId) {
      throw new AppError(
        'يرجى اختيار المحافظة',
        400,
        'GOVERNORATE_REQUIRED'
      );
    }

    const isCityDiscoveryEnabled = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
      userId: req.user!.userId,
    });

    if (isCityDiscoveryEnabled) {
      let resolvedCityName = rawCityInput;
      if (!resolvedCityName && targetCityId) {
        const cRec = await prisma.city.findUnique({ where: { id: targetCityId } });
        if (cRec) resolvedCityName = cRec.nameAr;
      }

      const match = supportedAreasService.isAddressSupported({
        cityId: targetCityId,
        city: resolvedCityName,
        district: districtId || district,
        street: cleanedStreet,
        latitude: latitude ? parseFloat(String(latitude)) : undefined,
        longitude: longitude ? parseFloat(String(longitude)) : undefined,
      });

      if (!match.isSupported) {
        throw new AppError(
          match.rejectionReasonAr || 'عذراً، هذه المنطقة غير مشمولة بنطاق التوصيل حالياً.',
          400,
          'UNSUPPORTED_DELIVERY_AREA'
        );
      }

      if (match.canonicalCityId) {
        targetCityId = match.canonicalCityId;
      }
    }

    let resolvedDistrictId: string | null = districtId || null;
    if (!resolvedDistrictId && district && typeof district === 'string') {
      const districtRecord = await resolveOrCreateDistrict(targetCityId, district);
      resolvedDistrictId = districtRecord?.id ?? null;
    }

    if (isDefault) {
      await prisma.address.updateMany({
        where: { userId: req.user!.userId },
        data: { isDefault: false },
      });
    }

    let parsedType: any = 'HOME';
    const tStr = String(type || '').toUpperCase();
    if (tStr.includes('WORK')) parsedType = 'WORK';
    else if (tStr.includes('OTHER')) parsedType = 'OTHER';

    const address = await prisma.address.create({
      data: {
        userId: req.user!.userId,
        type: parsedType,
        recipientName: recipientName || 'المستلم',
        recipientPhone: recipientPhone || phone || '0500000000',
        street: cleanedStreet,
        buildingNumber: buildingNumber || building,
        apartmentNumber,
        floorNumber,
        postalCode,
        cityId: targetCityId,
        districtId: resolvedDistrictId,
        neighborhoodId: neighborhoodId || null,
        latitude: latitude != null && latitude !== '' ? parseFloat(String(latitude)) : null,
        longitude: longitude != null && longitude !== '' ? parseFloat(String(longitude)) : null,
        isDefault: isDefault ?? false,
      },
      include: { city: true, district: true, neighborhood: true },
    });

    ResponseUtil.created(res, formatAddressResponse(address), 'Address added successfully');
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const address = await prisma.address.findFirst({
      where: { id, userId: req.user!.userId },
      include: { city: true, district: true, neighborhood: true },
    });
    if (!address) throw new AppError('Address not found', 404);
    ResponseUtil.success(res, formatAddressResponse(address));
  } catch (error) {
    next(error);
  }
});

router.put('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.address.findFirst({
      where: { id, userId: req.user!.userId },
      include: { city: true },
    });
    if (!existing) throw new AppError('Address not found', 404);

    const {
      isDefault,
      type,
      recipientName,
      recipientPhone,
      phone,
      street,
      addressLine1,
      buildingNumber,
      building,
      apartmentNumber,
      floorNumber,
      postalCode,
      cityId,
      city,
      governorate,
      districtId,
      district,
      neighborhoodId,
      latitude,
      longitude,
    } = req.body;

    if (isDefault) {
      await prisma.address.updateMany({
        where: { userId: req.user!.userId },
        data: { isDefault: false },
      });
    }

    let parsedType: any = undefined;
    if (type) {
      const tStr = String(type).toUpperCase();
      if (tStr.includes('WORK')) parsedType = 'WORK';
      else if (tStr.includes('OTHER')) parsedType = 'OTHER';
      else parsedType = 'HOME';
    }

    let sanitizedStreet: string | undefined;
    if (street !== undefined || addressLine1 !== undefined) {
      const rawStreet = (street ?? addressLine1)?.toString() ?? '';
      if (containsCoordinates(rawStreet)) {
        throw new AppError(
          'يرجى عدم إدخال الإحداثيات في حقل اسم الشارع / المعلم البارز',
          400,
          'COORDINATES_IN_STREET_NOT_ALLOWED'
        );
      }
      const cleaned = cleanAddressText(rawStreet);
      if (!cleaned) {
        throw new AppError(
          'يرجى إدخال اسم الشارع / المعلم البارز',
          400,
          'STREET_REQUIRED'
        );
      }
      sanitizedStreet = cleaned;
    }

    const cityFieldProvided = cityId !== undefined || city !== undefined || governorate !== undefined;
    const rawCityInput = (city ?? governorate)?.toString().trim();
    let targetCityId: string = existing.cityId;
    if (cityFieldProvided) {
      if (cityId) {
        targetCityId = String(cityId);
      } else if (rawCityInput) {
        const matchedCity = await prisma.city.findFirst({
          where: {
            OR: [
              { id: rawCityInput },
              { nameAr: { contains: rawCityInput, mode: 'insensitive' } },
              { nameEn: { contains: rawCityInput, mode: 'insensitive' } },
            ],
          },
        });
        if (matchedCity) {
          targetCityId = matchedCity.id;
        } else {
          const areaMatch = supportedAreasService.matchSupportedArea(rawCityInput);
          if (areaMatch.isSupported && areaMatch.canonicalCityId) {
            await supportedAreasService.ensureDatabaseSync();
            targetCityId = areaMatch.canonicalCityId;
          } else {
            throw new AppError(
              areaMatch.rejectionReasonAr || 'يرجى اختيار محافظة مدعومة',
              400,
              'UNSUPPORTED_DELIVERY_AREA'
            );
          }
        }
      } else {
        throw new AppError('يرجى اختيار المحافظة', 400, 'GOVERNORATE_REQUIRED');
      }
    }

    const isCityDiscoveryEnabled = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
      userId: req.user!.userId,
    });

    if (isCityDiscoveryEnabled && (cityFieldProvided || latitude !== undefined || longitude !== undefined)) {
      let targetCityName = rawCityInput;
      if (!targetCityName && targetCityId) {
        const cRec = await prisma.city.findUnique({ where: { id: targetCityId } });
        if (cRec) targetCityName = cRec.nameAr;
      }

      const match = supportedAreasService.isAddressSupported({
        cityId: targetCityId,
        city: targetCityName,
        district: districtId || district,
        street: sanitizedStreet ?? existing.street,
        latitude: latitude !== undefined && latitude !== null ? parseFloat(String(latitude)) : existing.latitude,
        longitude: longitude !== undefined && longitude !== null ? parseFloat(String(longitude)) : existing.longitude,
      });

      if (!match.isSupported) {
        throw new AppError(
          match.rejectionReasonAr || 'عذراً، هذه المنطقة غير مشمولة بنطاق التوصيل حالياً.',
          400,
          'UNSUPPORTED_DELIVERY_AREA'
        );
      }

      if (match.canonicalCityId) {
        targetCityId = match.canonicalCityId;
      }
    }

    let resolvedDistrictId: string | undefined;
    if (districtId !== undefined) {
      resolvedDistrictId = districtId || null;
    } else if (district !== undefined && typeof district === 'string' && district.trim().length > 0) {
      const districtRecord = await resolveOrCreateDistrict(targetCityId, district);
      if (districtRecord) resolvedDistrictId = districtRecord.id;
    }

    const updateData: any = {
      ...(recipientName !== undefined ? { recipientName } : {}),
      ...(recipientPhone || phone ? { recipientPhone: recipientPhone || phone } : {}),
      ...(parsedType ? { type: parsedType } : {}),
      ...(sanitizedStreet !== undefined ? { street: sanitizedStreet } : {}),
      ...(buildingNumber !== undefined || building !== undefined
        ? { buildingNumber: buildingNumber ?? building }
        : {}),
      ...(apartmentNumber !== undefined ? { apartmentNumber } : {}),
      ...(floorNumber !== undefined ? { floorNumber } : {}),
      ...(postalCode !== undefined ? { postalCode } : {}),
      ...(cityFieldProvided ? { cityId: targetCityId } : {}),
      ...(resolvedDistrictId !== undefined ? { districtId: resolvedDistrictId } : {}),
      ...(neighborhoodId !== undefined ? { neighborhoodId } : {}),
      ...(latitude !== undefined
        ? { latitude: latitude !== null && latitude !== '' ? parseFloat(String(latitude)) : null }
        : {}),
      ...(longitude !== undefined
        ? { longitude: longitude !== null && longitude !== '' ? parseFloat(String(longitude)) : null }
        : {}),
      ...(isDefault !== undefined ? { isDefault } : {}),
    };

    const address = await prisma.address.update({
      where: { id },
      data: updateData,
      include: { city: true, district: true, neighborhood: true },
    });

    ResponseUtil.success(res, formatAddressResponse(address), 'Address updated successfully');
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    await prisma.address.delete({
      where: { id },
    });
    ResponseUtil.success(res, null, 'Address deleted successfully');
  } catch (error) {
    next(error);
  }
});

const setDefaultHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    await prisma.address.updateMany({
      where: { userId: req.user!.userId },
      data: { isDefault: false },
    });

    const address = await prisma.address.update({
      where: { id },
      data: { isDefault: true },
    });

    ResponseUtil.success(res, formatAddressResponse(address), 'Default address set');
  } catch (error) {
    next(error);
  }
};

router.patch('/:id/default', setDefaultHandler);
router.post('/:id/default', setDefaultHandler);

export const addressRoutes = router;
