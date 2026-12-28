import { Request, Response, NextFunction } from 'express';
import { JwtUtil, TokenPayload } from '../utils/jwt.util';
import { AppError } from './error.middleware';
import { prisma } from '../database/prisma';
import { AuthStateService } from '../modules/auth/auth-state.service';

declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
    }
  }
}

export const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (req.cookies && (req.cookies.accessToken || req.cookies.token)) {
      token = req.cookies.accessToken || req.cookies.token;
    }

    if (!token) {
      throw new AppError('يرجى تسجيل الدخول للمتابعة.', 401, 'UNAUTHORIZED');
    }

    const payload = JwtUtil.verifyAccessToken(token);
    const isSessionValid = await AuthStateService.isSessionActive(payload.userId, payload.sid, payload.iat);
    if (!isSessionValid) {
      throw new AppError('Session has been revoked. Please sign in again.', 401, 'SESSION_REVOKED');
    }

    // Verify user is still active in database
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, isActive: true, role: true },
    });

    if (!user || !user.isActive) {
      throw new AppError('User account is deactivated or not found.', 401);
    }

    if (user.role === 'ADMIN') {
      const { AdminSessionService } = await import('../modules/admin/admin-session.service');
      const isRevoked = await AdminSessionService.isSessionRevoked(payload.userId, payload.iat);
      if (isRevoked) {
        throw new AppError('الجلسة ملغاة أو منتهية الصلاحية. يرجى إعادة تسجيل الدخول.', 401, 'SESSION_REVOKED');
      }
    }

    // Ensure req.user reflects authoritative role from the database
    req.user = {
      ...payload,
      role: user.role,
    };
    next();
  } catch (error) {
    next(error);
  }
};

export const optionalAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (req.cookies && (req.cookies.accessToken || req.cookies.token)) {
      token = req.cookies.accessToken || req.cookies.token;
    }

    if (token) {
      const payload = JwtUtil.verifyAccessToken(token);
      const isSessionValid = await AuthStateService.isSessionActive(payload.userId, payload.sid, payload.iat);
      if (isSessionValid) {
        // Re-verify active status and authoritative role from PostgreSQL so
        // deactivated accounts and stale JWT role claims are never trusted.
        const user = await prisma.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, isActive: true, role: true },
        });
        if (user && user.isActive) {
          if (user.role === 'ADMIN') {
            const { AdminSessionService } = await import('../modules/admin/admin-session.service');
            const isRevoked = await AdminSessionService.isSessionRevoked(payload.userId, payload.iat);
            if (!isRevoked) {
              req.user = { ...payload, role: user.role };
            }
          } else {
            req.user = { ...payload, role: user.role };
          }
        }
      }
    }
    next();
  } catch {
    next();
  }
};

export const authorize = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('Unauthorized', 401));
    }
    if (roles.length && !roles.includes(req.user.role)) {
      return next(new AppError('Forbidden: Insufficient permissions', 403));
    }
    next();
  };
};

export const requireRole = (roles: string[]) => authorize(...roles);

export const requirePermissions = (permissions: string[]) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const { requirePermission } = await import('./rbac.middleware');
    return requirePermission(...permissions)(req, res, next);
  };
};

