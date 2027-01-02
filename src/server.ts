import { config } from './config';
import http from 'http';
import { createApp } from './app';
import { SocketService } from './services/websocket/socket.service';
import { WishlistAlertsJob } from './services/jobs/wishlist-alerts.job';
import { FlashSaleScheduler } from './services/jobs/flash-sale.job';
import { FollowScheduler } from './services/jobs/follow-counter.job';
import { CampaignBannerScheduler } from './services/jobs/campaign-banner.job';
import { RecommendationJobs } from './modules/recommendations/jobs/recommendation.jobs';
import { RewardsScheduler } from './services/jobs/rewards.job';
import { NotificationScheduler } from './modules/notifications/services/notification-scheduler';
import { CartAbandonmentJob } from './services/jobs/cart-abandonment.job';
import { SellerReserveScheduler } from './services/jobs/seller-reserve.job';
import { LauncherCampaignScheduler } from './services/jobs/launcher-campaign.job';
import { LegalPublishScheduler } from './services/jobs/legal-publish.job';
import { EmergencyOperationsScheduler } from './services/jobs/emergency-operations.job';
import { QueueService } from './services/jobs/queue.service';
import { prisma } from './database/prisma';
import { redis } from './database/redis';
import { remoteConfigService } from './modules/remote-config/remote-config.service';
import { adminSmsManagementService } from './modules/notifications/services/admin-sms-management.service';
import { interGovernorateRouteService } from './services/delivery/inter-governorate-route.service';

const startServer = async () => {
  try {
    const app = createApp();
    const server = http.createServer(app);

    // HTTP Keep-Alive connection reuse & timeout hardening for Cloudflare / Render proxy (§1, §2, §3)
    server.keepAliveTimeout = 65000; // Keep sockets open slightly longer than Cloudflare's 60s idle timeout
    server.headersTimeout = 66000;   // Headers timeout must exceed keepAliveTimeout per Node.js specification

    // Initialize Realtime WebSocket (Socket.io)
    SocketService.init(server);

    // Initialize Remote Configuration & System Feature Flags (§40)
    remoteConfigService.ensureInitialized().catch((err) => {
      console.warn('[RemoteConfig] Deferred init warning:', err?.message);
    });

    // Initialize Admin SMS Engine Published Runtime Configuration
    adminSmsManagementService.ensureInitialized().catch((err) => {
      console.warn('[SmsEngineConfig] Deferred init warning:', err?.message);
    });

    // Initialize & Seed Active Inter-Governorate Routes and Delivery Methods
    interGovernorateRouteService.seedDefaultRoutes().catch((err) => {
      console.warn('[InterGovRoutes] Deferred seed warning:', err?.message);
    });

    // Initialize Centralized SOUQNAA Notification Platform Scheduler (§53, §65)
    NotificationScheduler.get().start(30 * 1000);

    // Initialize Wishlist Background Alert Monitor
    WishlistAlertsJob.start(15);

    // Initialize Flash Sale Lifecycle & Reservation Monitor (Phase 40)
    FlashSaleScheduler.start(30 * 1000);

    // Initialize Two-Way Follow Notification & Counter Drift Scheduler
    FollowScheduler.start();

    // Initialize Promotional Campaign & Banner Engine (placements seeding & sync)
    // Defer initialization asynchronously to prevent cold-start delay before port binding (§1, §2)
    CampaignBannerScheduler.init().catch((err) => {
      console.warn('[CampaignBanner] Deferred init warning:', err?.message);
    });
    CampaignBannerScheduler.start(60 * 1000);

    // Initialize Recommendation Engine Scheduler & Workers (§20, §96)
    RecommendationJobs.initJobs();

    // Initialize SOUQNAA Coins & Rewards Expiration & Reconciliation Scheduler (§84, §85)
    RewardsScheduler.start(60 * 60 * 1000); // Hourly expiration & daily warning cycle

    // Initialize SOUQNA Cart Abandonment Reminder Engine
    CartAbandonmentJob.start(5);

    // Initialize SOUQNA Seller Financial Risk Reserve & Invariant Reconciliation Worker
    SellerReserveScheduler.start(60 * 60 * 1000); // Hourly check for 30-day mature releases

    // Initialize Seasonal Campaign & Launcher Icon Scheduler
    LauncherCampaignScheduler.init().catch((err) => {
      console.warn('[LauncherCampaign] Init warning:', err?.message);
    });
    LauncherCampaignScheduler.start(60 * 1000);

    // Initialize Dynamic Legal CMS Scheduled Publication Worker
    LegalPublishScheduler.start(60 * 1000);

    // Initialize Emergency Operations Scheduled Suspension & Restoration Worker
    EmergencyOperationsScheduler.init().catch((err) => {
      console.warn('[EmergencyOps] Init warning:', err?.message);
    });
    EmergencyOperationsScheduler.start(30 * 1000);

    // Start PostgreSQL durable background job workers & hourly housekeeping
    QueueService.startWorkers();

    server.listen(config.port, () => {
      console.log(`
🚀 سوقناا Backend API is running!
---------------------------------------------
🌍 Environment : ${config.env}
🔌 Port        : ${config.port}
🔗 API Base    : http://localhost:${config.port}${config.apiPrefix}
📡 WebSocket   : ws://localhost:${config.port}
🩺 Health Check: http://localhost:${config.port}/health
🚦 Readiness   : http://localhost:${config.port}/ready
📊 Telemetry   : http://localhost:${config.port}/telemetry/metrics
🌐 Cloudflare  : ${config.cloudflare.enabled ? 'Active/Proxied' : 'Direct'}
---------------------------------------------
      `);
      // Non-blocking visual search index warm-up (avoids cold-start delay on first photo search)
      setTimeout(() => {
        import('./modules/search/visual/catalog-visual-index.service')
          .then(({ catalogVisualIndexService }) => catalogVisualIndexService.ensureIndex())
          .catch((err) => console.warn('[VisualIndex] Startup warm-up skipped:', err?.message));
      }, 2000).unref();
    });

    // Graceful Shutdown & Connection Draining (§2)
    const shutdown = async (signal: string) => {
      console.log(`\nReceived ${signal}. Shutting down gracefully...`);
      NotificationScheduler.get().stop();
      WishlistAlertsJob.stop();
      FlashSaleScheduler.stop();
      FollowScheduler.stop();
      CampaignBannerScheduler.stop();
      RewardsScheduler.stop();
      CartAbandonmentJob.stop();
      SellerReserveScheduler.stop();
      LauncherCampaignScheduler.stop();
      LegalPublishScheduler.stop();
      EmergencyOperationsScheduler.stop();
      RecommendationJobs.stop();
      await QueueService.stopWorkers();

      // Drain WebSocket real-time connections
      try {
        await SocketService.get()?.close();
      } catch (wsErr: any) {
        console.warn('[Shutdown] Socket drain warning:', wsErr?.message);
      }

      // Close HTTP server with connection draining
      server.close(async () => {
        try {
          await redis.disconnect();
          await prisma.$disconnect();
          console.log('Database and Redis disconnected. Process terminated gracefully.');
          process.exit(0);
        } catch (dbErr: any) {
          console.error('[Shutdown] Disconnect error:', dbErr);
          process.exit(1);
        }
      });

      // Force exit if connections do not drain within 10 seconds
      setTimeout(() => {
        console.error('[Shutdown] Forceful termination after 10s timeout.');
        process.exit(1);
      }, 10000).unref();
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

// سوقناا — Promotional Engine & Mega Campaigns active
startServer();
