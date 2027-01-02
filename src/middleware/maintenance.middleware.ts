import { Request, Response, NextFunction } from 'express';
import { appLifecycleService } from '../modules/app-lifecycle/app-lifecycle.service';
import { resolveAppType, resolvePlatform } from './app-version.middleware';

export type MaintenanceScope = 'GLOBAL' | 'CUSTOMER' | 'SELLER' | 'ADMIN' | 'SERVICE';

export interface MaintenanceConfig {
  enabled: boolean;
  scope: MaintenanceScope;
  message: {
    ar: string;
    en: string;
  };
  estimatedEndTime?: string;
  allowLogin: boolean;
  allowBrowsing: boolean;
}

// In-memory runtime maintenance state with safe defaults
let currentMaintenanceConfig: MaintenanceConfig = {
  enabled: process.env.MAINTENANCE_MODE === 'true',
  scope: (process.env.MAINTENANCE_SCOPE as MaintenanceScope) || 'GLOBAL',
  message: {
    ar: 'سوقناا تحت الصيانة المجدولة حالياً لتحسين تجربتكم. سنعود قريباً!',
    en: 'SOUQNAA is currently undergoing scheduled maintenance. We will be back soon!',
  },
  estimatedEndTime: process.env.MAINTENANCE_ESTIMATED_END,
  allowLogin: false,
  allowBrowsing: false,
};

export const getMaintenanceConfig = (): MaintenanceConfig => ({
  ...currentMaintenanceConfig,
});

export const setMaintenanceConfig = (config: Partial<MaintenanceConfig>): MaintenanceConfig => {
  currentMaintenanceConfig = {
    ...currentMaintenanceConfig,
    ...config,
    message: {
      ...currentMaintenanceConfig.message,
      ...(config.message || {}),
    },
  };
  return currentMaintenanceConfig;
};

/**
 * Maintenance Mode Interceptor / Middleware.
 * Rejects requests with HTTP 503 and MAINTENANCE_MODE code when active,
 * checking both runtime in-memory config and persisted DB AppMaintenanceRule entries,
 * while bypassing health, config/maintenance, admin app-management, and auth routes.
 */
export const maintenanceMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const path = req.path.toLowerCase();

  // Always allow health checks, maintenance status inspection, and admin lifecycle management
  // so operators can always turn maintenance off and clients can still read maintenance messages.
  if (
    path === '/health' ||
    path.endsWith('/health') ||
    path === '/ready' ||
    path.endsWith('/ready') ||
    path.startsWith('/api/v1/app/config') ||
    path.startsWith('/api/v1/app/version-policy') ||
    path.startsWith('/api/v1/admin/app') ||
    path.startsWith('/api/v1/emergency') ||
    path.startsWith('/api/v1/admin/emergency-operations') ||
    path.includes('/config/maintenance') ||
    path.includes('/maintenance')
  ) {
    return next();
  }

  // 1. Check in-memory runtime maintenance state (env / /api/v1/config/maintenance)
  if (currentMaintenanceConfig.enabled) {
    const isCustomerRoute = path.includes('/cart') || path.includes('/orders') || path.includes('/checkout');
    const isSellerRoute = path.includes('/seller');
    const isAdminRoute = path.includes('/admin');

    let matchesScope = false;
    if (currentMaintenanceConfig.scope === 'GLOBAL') {
      matchesScope = true;
    } else if (currentMaintenanceConfig.scope === 'CUSTOMER' && isCustomerRoute) {
      matchesScope = true;
    } else if (currentMaintenanceConfig.scope === 'SELLER' && isSellerRoute) {
      matchesScope = true;
    } else if (currentMaintenanceConfig.scope === 'ADMIN' && isAdminRoute) {
      matchesScope = true;
    }

    if (matchesScope) {
      if (
        currentMaintenanceConfig.allowBrowsing &&
        req.method === 'GET' &&
        !path.includes('/auth') &&
        !path.includes('/checkout')
      ) {
        return next();
      }

      res.status(503).json({
        success: false,
        error: {
          code: 'MAINTENANCE_MODE',
          message: currentMaintenanceConfig.message.en,
          localizedMessage: currentMaintenanceConfig.message,
          estimatedEndTime: currentMaintenanceConfig.estimatedEndTime,
          allowBrowsing: currentMaintenanceConfig.allowBrowsing,
          requestId: req.requestId || req.headers['x-request-id'] || 'system',
        },
      });
      return;
    }
  }

  // 2. Check persisted DB AppMaintenanceRule (cached briefly in appLifecycleService)
  try {
    const appType = resolveAppType(req);
    const platform = resolvePlatform(req);
    const dbRule = await appLifecycleService.getActiveMaintenanceRule(appType, platform);

    if (dbRule && dbRule.enabled) {
      // Allow browsing for safe read-only GET requests if rule permits
      if (
        dbRule.allowBrowsing &&
        req.method === 'GET' &&
        !path.includes('/auth') &&
        !path.includes('/checkout')
      ) {
        return next();
      }

      const msgAr =
        dbRule.maintenanceMessageAr ||
        'سوقناا تحت الصيانة المجدولة حالياً لتحسين تجربتكم. سنعود قريباً!';
      const msgEn =
        dbRule.maintenanceMessageEn ||
        'SOUQNAA is currently undergoing scheduled maintenance. We will be back soon!';

      res.status(503).json({
        success: false,
        error: {
          code: 'MAINTENANCE_MODE',
          message: msgEn,
          localizedMessage: { ar: msgAr, en: msgEn },
          isEmergency: dbRule.isEmergency === true,
          estimatedEndTime: dbRule.maintenanceEnd?.toISOString?.() ?? undefined,
          allowBrowsing: dbRule.allowBrowsing === true,
          requestId: req.requestId || req.headers['x-request-id'] || 'system',
        },
      });
      return;
    }
  } catch {
    // Fail open safely if DB lookup fails temporarily
  }

  next();
};
