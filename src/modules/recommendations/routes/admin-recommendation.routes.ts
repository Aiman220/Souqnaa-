import { Router } from 'express';
import { adminRecommendationController } from '../controllers/admin-recommendation.controller';
import { authenticate, authorize } from '../../../middleware/auth.middleware';

export const adminRecommendationRoutes = Router();

// Protect admin recommendation endpoints
adminRecommendationRoutes.use(authenticate, authorize('ADMIN'));

// GET /admin/recommendations/analytics (§71)
adminRecommendationRoutes.get('/analytics', (req, res) =>
  adminRecommendationController.getAnalytics(req, res)
);

// GET /admin/recommendations/config (§72)
adminRecommendationRoutes.get('/config', (req, res) =>
  adminRecommendationController.getConfig(req, res)
);

// PUT /admin/recommendations/config (§72)
adminRecommendationRoutes.put('/config', (req, res) =>
  adminRecommendationController.updateConfig(req, res)
);

// POST /admin/recommendations/train (§20)
adminRecommendationRoutes.post('/train', (req, res) =>
  adminRecommendationController.triggerTraining(req, res)
);

// POST /admin/recommendations/rollback (§21)
adminRecommendationRoutes.post('/rollback', (req, res) =>
  adminRecommendationController.rollbackModel(req, res)
);

// ── Read-Only Recommendation Engine Monitoring APIs (ADMIN only) ──
adminRecommendationRoutes.get('/monitoring/overview', (req, res) =>
  adminRecommendationController.getMonitoringOverview(req, res)
);
adminRecommendationRoutes.get('/monitoring/performance', (req, res) =>
  adminRecommendationController.getMonitoringPerformance(req, res)
);
adminRecommendationRoutes.get('/monitoring/model', (req, res) =>
  adminRecommendationController.getMonitoringModel(req, res)
);
adminRecommendationRoutes.get('/monitoring/events', (req, res) =>
  adminRecommendationController.getMonitoringEvents(req, res)
);
adminRecommendationRoutes.get('/monitoring/business', (req, res) =>
  adminRecommendationController.getMonitoringBusiness(req, res)
);
adminRecommendationRoutes.get('/monitoring/alerts', (req, res) =>
  adminRecommendationController.getMonitoringAlerts(req, res)
);

// ── TEMPORARY Admin-Only Cloudflare R2 Connectivity Diagnostic ──
// Remove after verifying production `souqnaa-ml-production` connectivity.
adminRecommendationRoutes.post('/diagnostics/r2-connectivity', (req, res) =>
  adminRecommendationController.testR2Connectivity(req, res)
);
