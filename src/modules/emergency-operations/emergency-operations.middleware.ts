import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../middleware/error.middleware';
import { prisma } from '../../database/prisma';
import { emergencyOperationsService } from './emergency-operations.service';
import {
  EmergencyEvaluationResult,
  EmergencyGeoContext,
  EmergencyModuleKey,
} from './emergency-operations.types';

export class EmergencyBlockedError extends AppError {
  public readonly emergencyDetails: EmergencyEvaluationResult;

  constructor(evaluation: EmergencyEvaluationResult) {
    const msg = `${evaluation.messageAr} | ${evaluation.messageEn}`;
    super(msg, 503, evaluation.reasonCode);
    this.emergencyDetails = evaluation;
  }
}

export function extractGeoFromRequest(req: Request): EmergencyGeoContext {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;
  const query = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, any>;
  const headers = req.headers || {};

  return {
    countryId:
      body.countryId ||
      query.countryId ||
      (headers['x-country-id'] as string) ||
      null,
    governorateId:
      body.governorateId ||
      query.governorateId ||
      (headers['x-governorate-id'] as string) ||
      null,
    cityId:
      body.cityId ||
      query.cityId ||
      (headers['x-delivery-city-id'] as string) ||
      (headers['x-city-id'] as string) ||
      null,
    deliveryAreaId:
      body.destinationAreaId ||
      body.deliveryAreaId ||
      body.deliveryZoneId ||
      query.destinationAreaId ||
      query.deliveryAreaId ||
      (headers['x-delivery-area-id'] as string) ||
      null,
    cityName:
      body.cityName ||
      query.cityName ||
      (headers['x-destination-city'] as string) ||
      null,
    governorateName:
      body.governorateName ||
      query.governorateName ||
      null,
    districtId: body.districtId || query.districtId || null,
    deliveryZoneId: body.deliveryZoneId || query.deliveryZoneId || null,
  };
}

export async function resolveGeoFromAddressId(addressId?: string | null): Promise<EmergencyGeoContext | undefined> {
  if (!addressId) return undefined;
  try {
    const address = await prisma.address.findUnique({
      where: { id: addressId },
      include: {
        city: {
          include: {
            governorate: true,
            country: true,
          },
        },
        district: true,
      },
    });
    if (!address) return undefined;
    return {
      countryId: address.city?.countryId || null,
      governorateId: address.city?.governorateId || null,
      cityId: address.cityId || null,
      districtId: address.districtId || null,
      deliveryAreaId: address.districtId || address.cityId || null,
      cityName: address.city?.nameAr || address.city?.nameEn || null,
      governorateName: address.city?.governorate?.nameAr || address.city?.governorate?.nameEn || null,
    };
  } catch {
    return undefined;
  }
}

export function buildEmergencyHttpPayload(evaluation: EmergencyEvaluationResult, requestId?: string) {
  return {
    success: false,
    error: {
      code: evaluation.reasonCode,
      moduleKey: evaluation.moduleKey,
      status: evaluation.effectiveStatus,
      mode: evaluation.mode,
      displayMode: evaluation.displayMode,
      fullScreenNotice: evaluation.fullScreenNotice,
      bannerEnabled: evaluation.bannerEnabled,
      message: evaluation.messageAr,
      localizedMessage: {
        ar: evaluation.messageAr,
        en: evaluation.messageEn,
      },
      expectedRestorationAt: evaluation.expectedRestorationAt || undefined,
      allowSupportContact: evaluation.allowSupportContact,
      supportContact: {
        labelAr: evaluation.supportContactLabelAr,
        labelEn: evaluation.supportContactLabelEn,
        url: evaluation.supportUrl,
        phone: evaluation.supportPhone,
      },
      regionalRestriction: evaluation.matchedRegionalRestriction || undefined,
      requestId: requestId || 'system',
    },
  };
}

/**
 * Throws or sends structured HTTP 503 if the specified module (or its regional scope) is suspended.
 */
export async function assertEmergencyModuleOperational(
  moduleKey: EmergencyModuleKey,
  geo?: EmergencyGeoContext
): Promise<void> {
  const evaluation = await emergencyOperationsService.evaluateAccess(moduleKey, geo);
  if (!evaluation.allowed) {
    throw new EmergencyBlockedError(evaluation);
  }
}

/**
 * Express middleware enforcing emergency module controls at the backend boundary.
 */
export const requireEmergencyModule = (
  moduleKey: EmergencyModuleKey,
  options?: {
    geoResolver?: (req: Request) => Promise<EmergencyGeoContext | undefined> | EmergencyGeoContext | undefined;
    onlyWhen?: (req: Request) => boolean | Promise<boolean>;
  }
) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (options?.onlyWhen) {
        const shouldCheck = await options.onlyWhen(req);
        if (!shouldCheck) {
          return next();
        }
      }

      let geo: EmergencyGeoContext | undefined = extractGeoFromRequest(req);
      if (options?.geoResolver) {
        const customGeo = await options.geoResolver(req);
        if (customGeo) {
          geo = { ...geo, ...customGeo };
        }
      }

      const evaluation = await emergencyOperationsService.evaluateAccess(moduleKey, geo);
      if (!evaluation.allowed) {
        const reqId = req.requestId || (req.headers['x-request-id'] as string) || 'system';
        res.status(503).json(buildEmergencyHttpPayload(evaluation, reqId));
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
};
