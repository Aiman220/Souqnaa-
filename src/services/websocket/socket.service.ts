import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { randomUUID } from 'crypto';
import { JwtUtil } from '../../utils/jwt.util';
import { prisma } from '../../database/prisma';
import { verifyProductPayload, verifyOrderPayload } from '../../modules/chat/chat.routes';
import { redis } from '../../database/redis';
import { sendChatNotification, markChatNotificationsAsRead } from '../../modules/chat/chat.notification';
import { config } from '../../config';
import { SupportAgentStatus, SupportConversationStatus } from '@prisma/client';
import { backendTelemetry } from '../telemetry/backend-telemetry.service';
import { hasActiveSession } from '../../utils/auth-session.util';
import { AdminRbacService } from '../../modules/admin/admin-rbac.service';

export class SocketService {
  private static instance: SocketService;
  private io!: Server;
  private userSockets = new Map<string, string[]>(); // userId -> socketIds
  private userLastSeen = new Map<string, Date>(); // userId -> Date
  private userMessageTimestamps = new Map<string, number[]>(); // userId -> timestamps for rate limiting
  private userTypingTimestamps = new Map<string, number[]>(); // userId -> timestamps for typing rate limiting
  private conversationMetaCache = new Map<
    string,
    {
      baseConvId: string;
      altRoom: string | null;
      memberUserIds: string[];
      expiresAt: number;
    }
  >();
  private pendingDisconnectTimers = new Map<string, NodeJS.Timeout>(); // userId -> grace period timer
  public readonly DISCONNECT_GRACE_PERIOD_MS = 5000; // 5 second grace period to prevent false offline transitions

  private checkMessageRateLimit(userId: string): boolean {
    const now = Date.now();
    const timestamps = this.userMessageTimestamps.get(userId) || [];
    const windowStart = now - 60 * 1000; // 1 minute sliding window
    const recent = timestamps.filter((t) => t > windowStart);
    const limit = config.rateLimits?.chatMessagesPerMinute || 60;
    
    if (recent.length >= limit) {
      return false;
    }
    
    recent.push(now);
    this.userMessageTimestamps.set(userId, recent);
    return true;
  }

  private checkTypingRateLimit(userId: string): boolean {
    const now = Date.now();
    const timestamps = this.userTypingTimestamps.get(userId) || [];
    const windowStart = now - 10 * 1000; // 10 second sliding window
    const recent = timestamps.filter((t) => t > windowStart);
    // Allow maximum 25 typing events per 10 seconds per user
    if (recent.length >= 25) {
      return false;
    }
    recent.push(now);
    this.userTypingTimestamps.set(userId, recent);
    return true;
  }

  private async adminHasAnyPermission(userId: string, permissions: string[]): Promise<boolean> {
    try {
      const assigned = await AdminRbacService.getUserPermissions(userId);
      return permissions.some((permission) => assigned.has(permission));
    } catch {
      return false;
    }
  }

  public async resolveAndCacheConversationMeta(
    cleanConvId: string,
    _requestingUserId?: string
  ): Promise<{ baseConvId: string; altRoom: string | null; memberUserIds: string[] } | null> {
    const cached = this.conversationMetaCache.get(cleanConvId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }

    try {
      let altRoom: string | null = null;
      let baseConvId = cleanConvId;
      let supportRequesterId: string | null = null;
      let supportAgentUserId: string | null = null;

      const supConv = await prisma.supportConversation.findFirst({
        where: {
          OR: [
            { id: cleanConvId },
            { conversationId: cleanConvId },
            { id: cleanConvId.toLowerCase() },
            { conversationId: cleanConvId.toLowerCase() },
          ],
        },
        include: { assignedAgent: true },
      });

      if (supConv) {
        altRoom =
          supConv.id.toLowerCase() === cleanConvId.toLowerCase()
            ? supConv.conversationId
            : supConv.id;
        baseConvId = supConv.conversationId;
        supportRequesterId = supConv.requesterId;
        supportAgentUserId = supConv.assignedAgent?.adminUserId || null;
      }

      const members = await prisma.conversationMember.findMany({
        where: {
          conversationId: { in: [cleanConvId, ...(altRoom ? [altRoom] : []), baseConvId] },
        },
        select: { userId: true },
      });

      const memberSet = new Set<string>(members.map((m) => m.userId));
      if (supportRequesterId) memberSet.add(supportRequesterId);
      if (supportAgentUserId) memberSet.add(supportAgentUserId);

      const meta = {
        baseConvId,
        altRoom,
        memberUserIds: Array.from(memberSet),
        expiresAt: Date.now() + 5 * 60 * 1000,
      };

      this.conversationMetaCache.set(cleanConvId, meta);
      this.conversationMetaCache.set(baseConvId, meta);
      if (altRoom) this.conversationMetaCache.set(altRoom, meta);

      return meta;
    } catch (_) {
      return null;
    }
  }

  static init(httpServer: HttpServer): SocketService {
    if (!SocketService.instance) {
      SocketService.instance = new SocketService();
      SocketService.instance.setup(httpServer);
    }
    return SocketService.instance;
  }

  static get(): SocketService {
    return SocketService.instance;
  }

  public async close(): Promise<void> {
    if (this.io) {
      try {
        await new Promise<void>((resolve) => {
          this.io.close(() => {
            console.log('[Socket.IO] Server closed and connections drained.');
            resolve();
          });
        });
      } catch (err: any) {
        console.warn('[Socket.IO] Error during close:', err?.message);
      }
    }
  }

  isUserOnline(userId: string): boolean {
    const sockets = this.userSockets.get(userId);
    return !!(sockets && sockets.length > 0);
  }

  getOnlineUsersCount(): number {
    let count = 0;
    for (const sockets of this.userSockets.values()) {
      if (sockets && sockets.length > 0) count++;
    }
    return count;
  }

  isUserInConversation(userId: string, conversationId: string): boolean {
    if (!this.io) return false;
    const sockets = this.userSockets.get(userId);
    if (!sockets || sockets.length === 0) return false;
    const room = this.io.sockets.adapter.rooms.get(`conversation:${conversationId}`);
    if (!room) return false;
    return sockets.some((sid) => room.has(sid));
  }

  async getLastSeen(userId: string): Promise<Date | null> {
    const memoryLastSeen = this.userLastSeen.get(userId);
    if (memoryLastSeen) return memoryLastSeen;
    try {
      const redisVal = await redis.get(`user:last_seen:${userId}`);
      if (redisVal) {
        const d = new Date(redisVal);
        if (!isNaN(d.getTime())) {
          this.userLastSeen.set(userId, d);
          return d;
        }
      }
      const lastMsg = await prisma.message.findFirst({
        where: { senderId: userId },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (lastMsg) return lastMsg.createdAt;
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { updatedAt: true },
      });
      return user?.updatedAt || null;
    } catch (_) {
      return null;
    }
  }

  public async handleUserOnline(userId: string): Promise<void> {
    if (!userId || userId.startsWith('guest_')) return;
    try {
      const now = new Date();

      // If user is a support agent / admin, update support presence in DB & Redis and broadcast
      try {
        const agent = await prisma.supportAgent.findUnique({
          where: { adminUserId: userId },
          include: { assignedConversations: { select: { id: true, conversationId: true } } },
        });
        if (agent) {
          const newStatus = agent.status === SupportAgentStatus.OFFLINE ? SupportAgentStatus.ONLINE : agent.status;
          await prisma.supportAgent.update({
            where: { id: agent.id },
            data: { online: true, status: newStatus, lastSeenAt: now },
          });
          await redis.set(`agent:${agent.id}:presence`, 'ONLINE', 60 * 60).catch(() => {});

          const agentStatusData = {
            agentId: agent.id,
            adminUserId: userId,
            displayName: agent.displayName,
            status: newStatus,
            online: true,
          };

          this.io.emit('support:agent:online', agentStatusData);
          this.io.emit('support:agent:status_changed', agentStatusData);

          // Emit to all conversations assigned to this agent
          for (const ac of agent.assignedConversations) {
            this.io.to(`conversation:${ac.conversationId}`).emit('support:agent:status_changed', agentStatusData);
            if (ac.id !== ac.conversationId) {
              this.io.to(`conversation:${ac.id}`).emit('support:agent:status_changed', agentStatusData);
            }
          }
        }
      } catch (agentErr) {
        console.error(`[Socket.IO] handleUserOnline supportAgent error for ${userId}:`, agentErr);
      }

      const memberships = await prisma.conversationMember.findMany({
        where: { userId },
        select: { conversationId: true },
      });
      const convIds = memberships.map((m) => m.conversationId);
      if (convIds.length === 0) return;

      const coMembers = await prisma.conversationMember.findMany({
        where: {
          conversationId: { in: convIds },
          userId: { not: userId },
        },
        select: { userId: true, conversationId: true },
      });

      const presencePayload = {
        userId,
        isOnline: true,
        lastSeen: new Date().toISOString(),
      };

      const notifiedUsers = new Set<string>();
      for (const cm of coMembers) {
        if (!notifiedUsers.has(cm.userId)) {
          notifiedUsers.add(cm.userId);
          this.io.to(`user:${cm.userId}`).emit('user:online', { ...presencePayload, conversationId: cm.conversationId });
          this.io.to(`user:${cm.userId}`).emit('user:presence', { ...presencePayload, conversationId: cm.conversationId });
        }
        this.io.to(`conversation:${cm.conversationId}`).emit('user:online', { ...presencePayload, conversationId: cm.conversationId });
        this.io.to(`conversation:${cm.conversationId}`).emit('user:presence', { ...presencePayload, conversationId: cm.conversationId });
      }
    } catch (err) {
      console.error(`[Socket.IO] handleUserOnline error for ${userId}:`, err);
    }
  }

  public async handleUserOffline(userId: string): Promise<void> {
    if (!userId || userId.startsWith('guest_')) return;
    try {
      const now = new Date();
      this.userLastSeen.set(userId, now);
      await redis.set(`user:last_seen:${userId}`, now.toISOString(), 60 * 60 * 24 * 30).catch(() => {});

      // If user is a support agent, update agent offline status in DB & Redis and broadcast
      try {
        const agent = await prisma.supportAgent.findUnique({
          where: { adminUserId: userId },
          include: { assignedConversations: { select: { id: true, conversationId: true } } },
        });
        if (agent) {
          await prisma.supportAgent.update({
            where: { id: agent.id },
            data: { online: false, status: SupportAgentStatus.OFFLINE, lastSeenAt: now },
          });
          await redis.set(`agent:${agent.id}:presence`, 'OFFLINE', 60 * 60).catch(() => {});

          const agentStatusData = {
            agentId: agent.id,
            adminUserId: userId,
            displayName: agent.displayName,
            status: 'OFFLINE',
            online: false,
            lastSeen: now.toISOString(),
          };

          this.io.emit('support:agent:offline', agentStatusData);
          this.io.emit('support:agent:status_changed', agentStatusData);

          // Emit to all conversations assigned to this agent
          for (const ac of agent.assignedConversations) {
            this.io.to(`conversation:${ac.conversationId}`).emit('support:agent:status_changed', agentStatusData);
            if (ac.id !== ac.conversationId) {
              this.io.to(`conversation:${ac.id}`).emit('support:agent:status_changed', agentStatusData);
            }
          }
        }
      } catch (agentErr) {
        console.error(`[Socket.IO] handleUserOffline supportAgent error for ${userId}:`, agentErr);
      }

      const memberships = await prisma.conversationMember.findMany({
        where: { userId },
        select: { conversationId: true },
      });
      const convIds = memberships.map((m) => m.conversationId);
      if (convIds.length === 0) return;

      const coMembers = await prisma.conversationMember.findMany({
        where: {
          conversationId: { in: convIds },
          userId: { not: userId },
        },
        select: { userId: true, conversationId: true },
      });

      const presencePayload = {
        userId,
        isOnline: false,
        lastSeen: now.toISOString(),
      };

      const notifiedUsers = new Set<string>();
      for (const cm of coMembers) {
        if (!notifiedUsers.has(cm.userId)) {
          notifiedUsers.add(cm.userId);
          this.io.to(`user:${cm.userId}`).emit('user:offline', { ...presencePayload, conversationId: cm.conversationId });
          this.io.to(`user:${cm.userId}`).emit('user:presence', { ...presencePayload, conversationId: cm.conversationId });
        }
        this.io.to(`conversation:${cm.conversationId}`).emit('user:offline', { ...presencePayload, conversationId: cm.conversationId });
        this.io.to(`conversation:${cm.conversationId}`).emit('user:presence', { ...presencePayload, conversationId: cm.conversationId });
      }
    } catch (err) {
      console.error(`[Socket.IO] handleUserOffline error for ${userId}:`, err);
    }
  }

  private setup(httpServer: HttpServer): void {
    this.io = new Server(httpServer, {
      cors: {
        origin: (origin, callback) => {
          if (!origin) {
            // Allow mobile apps, curl, flutter native sockets without origin
            callback(null, true);
          } else if (
            (config.env !== 'production' && config.corsOrigin === '*') ||
            (config.env !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) ||
            /^https:\/\/(souqnaa(-[a-zA-Z0-9]+)?)\.onrender\.com$/.test(origin) ||
            /^https:\/\/(souqnaa(-[a-zA-Z0-9]+)?)\.(web\.app|firebaseapp\.com)$/.test(origin) ||
            /^https:\/\/([a-zA-Z0-9-]+\.)?souqnaa\.com$/.test(origin)
          ) {
            callback(null, true);
          } else {
            callback(new Error('Cross-Origin Request Blocked by SOUQNA CORS policy'));
          }
        },
        methods: ['GET', 'POST'],
      },
      pingTimeout: 20000,
      pingInterval: 25000,
      transports: ['websocket', 'polling'],
    });

    // JWT Authentication for WebSocket (with seamless guest fallback)
    this.io.use(async (socket, next) => {
      try {
        const auth = socket.handshake.auth;
        const headers = socket.handshake.headers;
        const query = socket.handshake.query;

        let rawToken: any =
          auth?.token ||
          headers?.['authorization'] ||
          query?.token;

        if (!rawToken || typeof rawToken !== 'string' || !rawToken.trim()) {
          socket.data.user = { userId: `guest_${socket.id}`, role: 'GUEST' };
          return next();
        }

        const token = rawToken.replace(/^Bearer\s+/i, '').trim();
        if (!token) {
          socket.data.user = { userId: `guest_${socket.id}`, role: 'GUEST' };
          return next();
        }
        try {
          const payload = JwtUtil.verifyAccessToken(token);
          const activeSession = await redis.getAuthoritative(`active_session:${payload.userId}`);
          const user = await prisma.user.findUnique({ where: { id: payload.userId }, select: { id: true, role: true, isActive: true } });
          if (!hasActiveSession(payload.sid, activeSession) || !user?.isActive) {
            socket.data.user = { userId: `guest_${socket.id}`, role: 'GUEST' };
            socket.data.authError = 'Session expired or revoked';
            return next();
          }
          socket.data.user = { ...payload, role: user.role };
          console.log(`[Socket.IO] Authenticated user: ${payload.userId} (${payload.role})`);
        } catch (tokenErr: any) {
          console.warn(`[Socket.IO] [AUTH] Handshake token verification failed (expired or invalid). Falling back to guest.`);
          socket.data.user = { userId: `guest_${socket.id}`, role: 'GUEST' };
          socket.data.authError = 'Token expired or invalid';
        }
        next();
      } catch (err: any) {
        socket.data.user = { userId: `guest_${socket.id}`, role: 'GUEST' };
        next();
      }
    });

    this.io.on('connection', async (socket: Socket) => {
      const userId = socket.data.user?.userId;
      if (!userId) return;

      const isGuest = userId.startsWith('guest_');
      console.log(`[Socket.IO] ${isGuest ? 'Guest' : 'User'} connected: ${userId}, socket: ${socket.id}`);

      // Cancel pending offline transition if user reconnected within grace period
      const pendingTimer = this.pendingDisconnectTimers.get(userId);
      backendTelemetry.recordSocketConnection(!!pendingTimer);

      if (socket.data.authError) {
        socket.emit('auth:error', { message: socket.data.authError });
      }

      if (pendingTimer) {
        clearTimeout(pendingTimer);
        this.pendingDisconnectTimers.delete(userId);
        console.log(`[Socket.IO] Cancelled pending offline transition for user ${userId} (reconnected within grace period)`);
      }

      const existing = this.userSockets.get(userId) || [];
      const isFirstSocket = existing.length === 0;
      this.userSockets.set(userId, [...existing, socket.id]);

      // Join user room
      socket.join(`user:${userId}`);
      if (socket.data.user?.role === 'ADMIN') {
        try {
          const permissions = await AdminRbacService.getUserPermissions(userId);
          if (permissions.has('disputes:resolve')) socket.join('admin:disputes');
          if (permissions.has('dashboard:view')) {
            socket.join('admin:notifications');
            socket.join('admin:dashboard');
          }
          if (permissions.has('orders:view')) socket.join('admin:orders');
        } catch {
          // Do not grant administrator rooms when the permission service is unavailable.
        }
      }
      if (socket.data.user?.role === 'SELLER') {
        prisma.seller.findFirst({ where: { userId }, select: { id: true } })
          .then((s) => {
            if (s) {
              socket.join(`seller:${s.id}`);
            }
          })
          .catch(() => {});
      }

      // If this is the user's first active connection, announce online status to authorized conversation co-members
      if (isFirstSocket && !isGuest) {
        this.handleUserOnline(userId);
      }

      // Join authorized order room
      socket.on('join:order', async (orderId: string, ack?: (res: any) => void) => {
        try {
          if (!orderId || isGuest) {
            if (ack) ack({ success: false, error: 'Unauthorized to subscribe to order updates' });
            return;
          }
          const cleanOrderId = String(orderId).trim();
          const userRole = socket.data.user?.role;

          let isAuthorized = false;
          if (userRole === 'ADMIN') {
            isAuthorized = await this.adminHasAnyPermission(userId, ['orders:view']);
          } else {
            const order = await prisma.order.findFirst({
              where: {
                OR: [
                  { id: cleanOrderId },
                  { orderNumber: cleanOrderId },
                  { sellerOrders: { some: { id: cleanOrderId } } },
                  { sellerOrders: { some: { sellerOrderNumber: cleanOrderId } } },
                ],
              },
              select: {
                id: true,
                orderNumber: true,
                userId: true,
                sellerOrders: {
                  select: {
                    id: true,
                    sellerId: true,
                    seller: { select: { userId: true } },
                  },
                },
              },
            });

            if (order) {
              if (order.userId === userId) {
                isAuthorized = true;
              } else if (order.sellerOrders.some((so) => so.seller?.userId === userId || so.sellerId === userId)) {
                isAuthorized = true;
              }
            }
          }

          if (isAuthorized) {
            socket.join(`order:${cleanOrderId}`);
            console.log(`[Socket.IO] User ${userId} (${userRole}) joined authorized order room: order:${cleanOrderId}`);
            if (ack) ack({ success: true, room: `order:${cleanOrderId}` });
          } else {
            console.warn(`[Socket.IO] Unauthorized order subscription rejected for user ${userId} on order ${cleanOrderId}`);
            if (ack) ack({ success: false, error: 'Unauthorized to subscribe to this order' });
          }
        } catch (err: any) {
          console.error(`[Socket.IO] join:order error for ${userId}:`, err);
          if (ack) ack({ success: false, error: 'Failed to join order room' });
        }
      });

      
      // Join authorized dispute room (§ Phase 10)
      socket.on('join:dispute', async (disputeId: string, ack?: (res: any) => void) => {
        try {
          if (!disputeId || isGuest) {
            if (ack) ack({ success: false, error: 'Unauthorized to subscribe to dispute updates' });
            return;
          }
          const cleanDisputeId = String(disputeId).trim();
          const userRole = socket.data.user?.role;

          let isAuthorized = false;
          if (userRole === 'ADMIN') {
            isAuthorized = await this.adminHasAnyPermission(userId, ['disputes:resolve']);
          } else {
            const dispute = await prisma.dispute.findFirst({
              where: {
                OR: [{ id: cleanDisputeId }, { orderId: cleanDisputeId }],
              },
              select: {
                customerId: true,
                seller: { select: { userId: true } },
              },
            });

            if (dispute) {
              if (dispute.customerId === userId || dispute.seller?.userId === userId) {
                isAuthorized = true;
              }
            } else {
              const refund = await prisma.refundRequest.findFirst({
                where: {
                  OR: [{ id: cleanDisputeId }, { refundNumber: cleanDisputeId }, { orderId: cleanDisputeId }],
                },
                select: {
                  customerId: true,
                  seller: { select: { userId: true } },
                },
              });
              if (refund) {
                if (refund.customerId === userId || refund.seller?.userId === userId) {
                  isAuthorized = true;
                }
              }
            }
          }

          if (isAuthorized) {
            socket.join(`dispute:${cleanDisputeId}`);
            console.log(`[Socket.IO] User ${userId} (${userRole}) joined authorized dispute room: dispute:${cleanDisputeId}`);
            if (ack) ack({ success: true, room: `dispute:${cleanDisputeId}` });
          } else {
            console.warn(`[Socket.IO] Unauthorized dispute subscription rejected for user ${userId} on dispute ${cleanDisputeId}`);
            if (ack) ack({ success: false, error: 'Unauthorized to subscribe to this dispute' });
          }
        } catch (err: any) {
          console.error(`[Socket.IO] join:dispute error for ${userId}:`, err);
          if (ack) ack({ success: false, error: 'Failed to join dispute room' });
        }
      });

      socket.on('leave:dispute', (disputeId: string) => {
        if (disputeId) {
          const cleanDisputeId = String(disputeId).trim();
          socket.leave(`dispute:${cleanDisputeId}`);
          console.log(`[Socket.IO] User ${userId} left dispute room: dispute:${cleanDisputeId}`);
        }
      });

      socket.on('leave:order', (orderId: string) => {
        if (orderId) {
          const cleanOrderId = String(orderId).trim();
          socket.leave(`order:${cleanOrderId}`);
          console.log(`[Socket.IO] User ${userId} left order room: order:${cleanOrderId}`);
        }
      });

      // Join conversation room
      socket.on('join:conversation', async (data: any, ack?: (res: any) => void) => {
        const conversationId = typeof data === 'string' ? data.trim() : (data?.conversationId || data?.id)?.toString().trim();
        if (!conversationId || isGuest) {
          if (ack) ack({ success: false, error: 'Unauthorized to join conversation' });
          return;
        }

        try {
          let baseConvId = conversationId;
          const supConv = await prisma.supportConversation.findFirst({
            where: {
              OR: [{ id: conversationId }, { conversationId }],
            },
            include: { ticket: true, assignedAgent: true },
          });

          if (supConv) {
            baseConvId = supConv.conversationId;
          }

          // Authorize participants and only administrators with explicit support access.
          const userRole = socket.data.user?.role;
          const adminPermissions = userRole === 'ADMIN'
            ? await AdminRbacService.getUserPermissions(userId)
            : new Set<string>();
          const hasSupportAccess = adminPermissions.has('support:view') || adminPermissions.has('support:manage');
          const canManageSupport = adminPermissions.has('support:manage');
          let isAuthorized = false;

          if (userRole === 'ADMIN') {
            isAuthorized = hasSupportAccess;
          }

          if (!isAuthorized) {
            const member = await prisma.conversationMember.findUnique({
              where: {
                conversationId_userId: { conversationId: baseConvId, userId },
              },
            });
            if (member) {
              isAuthorized = true;
            } else if (supConv) {
              if (supConv.requesterId === userId) {
                isAuthorized = true;
              } else if (!supConv.assignedAgentId || supConv.assignedAgent?.adminUserId === userId) {
                const agent = await prisma.supportAgent.findUnique({ where: { adminUserId: userId } });
                if (agent) isAuthorized = true;
              }
            }
          }

          if (!isAuthorized) {
            console.warn(`[Socket.IO] Unauthorized join:conversation rejected for user ${userId} on conversation ${conversationId}`);
            if (ack) ack({ success: false, error: 'Unauthorized to access this conversation' });
            return;
          }

          socket.join(`conversation:${conversationId}`);
          if (supConv) {
            socket.join(`conversation:${supConv.id}`);
            socket.join(`conversation:${supConv.conversationId}`);

            // 1. Direct unread badge clearance upon opening support chat room
            const supportAgent = userRole === 'ADMIN'
              ? await prisma.supportAgent.findUnique({ where: { adminUserId: userId } })
              : null;
            const isAgent = hasSupportAccess || supportAgent !== null;
            const isSeller = userRole === 'SELLER';
            const updateField = isAgent
              ? { unreadAgentCount: 0 }
              : isSeller
              ? { unreadSellerCount: 0 }
              : { unreadCustomerCount: 0 };

            await prisma.supportConversation.update({
              where: { id: supConv.id },
              data: updateField,
            });

            await prisma.conversationMember.updateMany({
              where: { conversationId: supConv.conversationId, userId },
              data: { lastReadAt: new Date() },
            });

            // Room join must NOT mark messages read or emit premature blue ticks.
            // Read receipts are strictly triggered by explicit recipient read activity (message:seen or /read).

            // 2. Real join when supporter enters the chat room
            if (canManageSupport && (supConv.status === SupportConversationStatus.QUEUED || !supConv.assignedAgentId)) {
              let agent = supportAgent;
              if (!agent) {
                const adminUser = await prisma.user.findUnique({ where: { id: userId } });
                if (adminUser) {
                  agent = await prisma.supportAgent.create({
                    data: {
                      adminUserId: userId,
                      displayName: `${adminUser.firstName} ${adminUser.lastName}`.trim() || 'موظف الدعم',
                      active: true,
                      online: true,
                      status: SupportAgentStatus.ONLINE,
                    },
                  });
                }
              }
              if (agent && agent.active) {
                await prisma.supportConversation.update({
                  where: { id: supConv.id },
                  data: {
                    assignedAgentId: agent.id,
                    status: SupportConversationStatus.IN_PROGRESS,
                  },
                });
                if (supConv.ticket) {
                  await prisma.supportTicket.update({
                    where: { id: supConv.ticket.id },
                    data: {
                      assignedAgentId: agent.id,
                      status: SupportConversationStatus.IN_PROGRESS,
                    },
                  });
                }
                await prisma.supportAgent.update({
                  where: { id: agent.id },
                  data: { currentActiveChats: { increment: 1 } },
                });

                await prisma.conversationMember.upsert({
                  where: {
                    conversationId_userId: { conversationId: supConv.conversationId, userId },
                  },
                  update: { lastReadAt: new Date() },
                  create: { conversationId: supConv.conversationId, userId, lastReadAt: new Date() },
                });

                // Announce real agent join (deduplicated)
                const existingJoinMsg = await prisma.message.findFirst({
                  where: {
                    conversationId: supConv.conversationId,
                    type: 'system',
                    text: { contains: 'انضم موظف الدعم' },
                  },
                  include: {
                    sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
                  },
                });

                let joinMsg = existingJoinMsg;
                if (!joinMsg) {
                  joinMsg = await prisma.message.create({
                    data: {
                      conversationId: supConv.conversationId,
                      senderId: userId,
                      type: 'system',
                      text: `انضم موظف الدعم ${agent.displayName} للمحادثة لخدمتك.`,
                    },
                    include: {
                      sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
                    },
                  });
                }

                const payload = {
                  id: joinMsg.id,
                  conversationId: supConv.conversationId,
                  senderId: userId,
                  content: joinMsg.text,
                  type: joinMsg.type,
                  isInternal: false,
                  createdAt: joinMsg.createdAt.toISOString(),
                  sender: joinMsg.sender,
                };

                this.emitToConversation(supConv.conversationId, 'message:new', payload);
                if (supConv.id !== supConv.conversationId) {
                  this.emitToConversation(supConv.id, 'message:new', payload);
                }

                const assignPayload = {
                  conversationId: supConv.id,
                  ticketNumber: supConv.ticket?.ticketNumber,
                  agent: { id: agent.id, displayName: agent.displayName, avatar: agent.avatar },
                  status: SupportConversationStatus.IN_PROGRESS,
                };
                this.emitToConversation(supConv.conversationId, 'support:conversation:assigned', assignPayload);
                if (supConv.id !== supConv.conversationId) {
                  this.emitToConversation(supConv.id, 'support:conversation:assigned', assignPayload);
                }
                this.emitGlobal('support:queue:updated', { action: 'claimed', conversationId: supConv.id });
              }
            }
          }

          const conv = await prisma.conversation.findUnique({
            where: { id: baseConvId },
            include: { members: { include: { user: true } } },
          });

          if (conv) {
            // Cache conversation metadata for instant typing & presence dispatch
            const memberIds = conv.members.map((m) => m.userId);
            const cachedMeta = {
              baseConvId,
              altRoom: supConv ? (supConv.id.toLowerCase() === baseConvId.toLowerCase() ? supConv.conversationId : supConv.id) : null,
              memberUserIds: memberIds,
              expiresAt: Date.now() + 5 * 60 * 1000,
            };
            this.conversationMetaCache.set(baseConvId, cachedMeta);
            this.conversationMetaCache.set(conversationId, cachedMeta);
            if (supConv) {
              this.conversationMetaCache.set(supConv.id, cachedMeta);
              this.conversationMetaCache.set(supConv.conversationId, cachedMeta);
            }

            // Room join caches meta and joins socket room for broadcasts.
            // Room subscription must NEVER mark messages read or emit premature blue ticks.
            // Authoritative read receipts are emitted strictly upon recipient viewing via message:seen or /read.

            for (const member of conv.members) {
              if (member.userId !== userId) {
                const isOnline = this.isUserOnline(member.userId);
                const lastSeen = await this.getLastSeen(member.userId);
                const memberPresence = {
                  userId: member.userId,
                  isOnline,
                  lastSeen: lastSeen ? (lastSeen instanceof Date ? lastSeen.toISOString() : String(lastSeen)) : null,
                  conversationId: baseConvId,
                };
                socket.emit(isOnline ? 'user:online' : 'user:offline', memberPresence);
                socket.emit('user:presence', memberPresence);

                // Immediately inform the other member that THIS user joined/is online
                const myPresence = {
                  userId,
                  isOnline: true,
                  lastSeen: new Date().toISOString(),
                  conversationId: baseConvId,
                };
                this.emitToUser(member.userId, 'user:online', myPresence);
                this.emitToUser(member.userId, 'user:presence', myPresence);
              }
            }
          }

          // Emit assigned support agent presence to the joining socket
          if (supConv?.assignedAgent) {
            const agentUserId = supConv.assignedAgent.adminUserId;
            const isAgentOnline = this.isUserOnline(agentUserId);
            const agentStatus = isAgentOnline
              ? (supConv.assignedAgent.status === SupportAgentStatus.OFFLINE ? SupportAgentStatus.ONLINE : supConv.assignedAgent.status)
              : SupportAgentStatus.OFFLINE;

            const agentPresencePayload = {
              agentId: supConv.assignedAgent.id,
              adminUserId: agentUserId,
              status: agentStatus,
              online: isAgentOnline,
              conversationId: baseConvId,
            };

            socket.emit('support:agent:status_changed', agentPresencePayload);
            socket.emit('user:presence', {
              userId: agentUserId,
              isOnline: isAgentOnline,
              conversationId: baseConvId,
            });
            socket.emit(isAgentOnline ? 'user:online' : 'user:offline', {
              userId: agentUserId,
              isOnline: isAgentOnline,
              conversationId: baseConvId,
            });
          }

          // Notify other members in this conversation room that user joined/is online
          const joinPresence = {
            userId,
            isOnline: true,
            lastSeen: new Date().toISOString(),
            conversationId,
          };
          socket.to(`conversation:${conversationId}`).emit('user:online', joinPresence);
          socket.to(`conversation:${conversationId}`).emit('user:presence', joinPresence);

          if (ack) ack({ success: true, room: `conversation:${conversationId}` });
        } catch (e) {
          console.error('[Socket.IO] Error in join:conversation:', e);
          if (ack) ack({ success: false, error: 'Internal error joining conversation' });
        }
      });

      // Query presence
      socket.on('get:presence', async (data: any, ack?: (res: any) => void) => {
        const targetUserId = typeof data === 'string'
          ? data.trim()
          : (data?.targetUserId || data?.userId || data?.id)?.toString().trim();
        if (!targetUserId || isGuest) {
          if (ack) ack({ success: false, error: 'Target user ID is required' });
          return;
        }

        // Authorize: Requester must be ADMIN or share at least one conversation with target user
        const userRole = socket.data.user?.role;
        let isAuthorized = false;
        if (userRole === 'ADMIN') {
          isAuthorized = await this.adminHasAnyPermission(userId, ['support:view', 'support:manage']);
        } else {
          const shared = await prisma.conversationMember.findFirst({
            where: {
              userId,
              conversation: {
                members: { some: { userId: targetUserId } },
              },
            },
          });
          if (shared) isAuthorized = true;
        }

        if (!isAuthorized) {
          if (ack) ack({ success: false, error: 'Unauthorized to view presence for this user' });
          return;
        }

        const isOnline = this.isUserOnline(targetUserId);
        const lastSeen = await this.getLastSeen(targetUserId);
        const presencePayload = {
          userId: targetUserId,
          isOnline,
          lastSeen: lastSeen ? (lastSeen instanceof Date ? lastSeen.toISOString() : String(lastSeen)) : null,
        };
        socket.emit(isOnline ? 'user:online' : 'user:offline', presencePayload);
        socket.emit('user:presence', presencePayload);
        if (ack) ack({ success: true, presence: presencePayload });
      });

      // Leave conversation room
      socket.on('leave:conversation', async (data: any) => {
        const conversationId = typeof data === 'string' ? data.trim() : (data?.conversationId || data?.id)?.toString().trim();
        if (!conversationId) return;
        socket.leave(`conversation:${conversationId}`);
        try {
          const supConv = await prisma.supportConversation.findFirst({
            where: { OR: [{ id: conversationId }, { conversationId }] },
          });
          if (supConv) {
            socket.leave(`conversation:${supConv.id}`);
            socket.leave(`conversation:${supConv.conversationId}`);
          }
        } catch (_) {}
      });

      // Unified typing indicators with authorization, in-memory caching, and zero latency
      const handleTypingEvent = async (convId: string, isTyping: boolean) => {
        if (isGuest) return;
        const cleanConvId = convId.trim();
        if (!cleanConvId) return;

        // Rate-limit typing events to prevent abuse
        if (!this.checkTypingRateLimit(userId)) {
          return;
        }

        const typingPayload: any = {
          conversationId: cleanConvId,
          userId,
          isTyping,
        };

        const now = Date.now();
        const cached = this.conversationMetaCache.get(cleanConvId);

        // Fast path 1: Instant dispatch from in-memory cached membership (0ms latency)
        if (cached && cached.expiresAt > now) {
          const isAuthorized = socket.rooms.has(`conversation:${cleanConvId}`) || cached.memberUserIds.includes(userId);
          if (!isAuthorized) return;

          typingPayload.altConversationId = cached.altRoom;
          const rawRooms = [cleanConvId, ...(cached.altRoom ? [cached.altRoom] : []), cached.baseConvId];
          const uniqueRooms = Array.from(new Set(rawRooms.filter(Boolean)));

          for (const r of uniqueRooms) {
            socket.to(`conversation:${r}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
            socket.to(`conversation:${r}`).emit('typing:status', typingPayload);
          }

          for (const targetUid of cached.memberUserIds) {
            if (targetUid !== userId) {
              this.io.to(`user:${targetUid}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
              this.io.to(`user:${targetUid}`).emit('typing:status', typingPayload);
            }
          }
          return;
        }

        // Fast path 2: Socket has already authorized and joined the room in join:conversation
        if (socket.rooms.has(`conversation:${cleanConvId}`)) {
          // Immediately broadcast to conversation room without blocking on DB
          socket.to(`conversation:${cleanConvId}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
          socket.to(`conversation:${cleanConvId}`).emit('typing:status', typingPayload);

          // Asynchronously resolve metadata and deliver to co-members' user rooms in background
          this.resolveAndCacheConversationMeta(cleanConvId, userId).then((meta) => {
            if (!meta) return;
            if (meta.altRoom) {
              typingPayload.altConversationId = meta.altRoom;
              socket.to(`conversation:${meta.altRoom}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
              socket.to(`conversation:${meta.altRoom}`).emit('typing:status', typingPayload);
            }
            for (const targetUid of meta.memberUserIds) {
              if (targetUid !== userId) {
                this.io.to(`user:${targetUid}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
                this.io.to(`user:${targetUid}`).emit('typing:status', typingPayload);
              }
            }
          }).catch(() => {});
          return;
        }

        // Fallback cold path: resolve metadata from database, verify authorization, and emit
        const meta = await this.resolveAndCacheConversationMeta(cleanConvId, userId);
        if (!meta) return;

        const isAuthorized = socket.rooms.has(`conversation:${cleanConvId}`) || meta.memberUserIds.includes(userId);
        if (!isAuthorized) return;

        typingPayload.altConversationId = meta.altRoom;
        const rawRooms = [cleanConvId, ...(meta.altRoom ? [meta.altRoom] : []), meta.baseConvId];
        const uniqueRooms = Array.from(new Set(rawRooms.filter(Boolean)));

        for (const r of uniqueRooms) {
          socket.to(`conversation:${r}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
          socket.to(`conversation:${r}`).emit('typing:status', typingPayload);
        }

        for (const targetUid of meta.memberUserIds) {
          if (targetUid !== userId) {
            this.io.to(`user:${targetUid}`).emit(isTyping ? 'typing:start' : 'typing:stop', typingPayload);
            this.io.to(`user:${targetUid}`).emit('typing:status', typingPayload);
          }
        }
      };

      const parseTypingData = (data: any): { convId: string | null; isTyping?: boolean } => {
        if (typeof data === 'string') {
          return { convId: data.trim() };
        }
        const convId = (data?.conversationId || data?.conversation_id || data?.id)?.toString().trim() || null;
        let isTyping: boolean | undefined = undefined;
        if (data?.isTyping !== undefined) {
          isTyping = data.isTyping === true || data.isTyping === 'true' || data.isTyping === 1;
        }
        return { convId, isTyping };
      };

      socket.on('typing:start', async (data: any) => {
        const { convId } = parseTypingData(data);
        if (convId) await handleTypingEvent(convId, true);
      });

      socket.on('support:typing:start', async (data: any) => {
        const { convId } = parseTypingData(data);
        if (convId) await handleTypingEvent(convId, true);
      });

      socket.on('typing:stop', async (data: any) => {
        const { convId } = parseTypingData(data);
        if (convId) await handleTypingEvent(convId, false);
      });

      socket.on('support:typing:stop', async (data: any) => {
        const { convId } = parseTypingData(data);
        if (convId) await handleTypingEvent(convId, false);
      });

      socket.on('typing', async (data: any) => {
        const { convId, isTyping } = parseTypingData(data);
        if (convId) await handleTypingEvent(convId, isTyping !== undefined ? isTyping : true);
      });

      socket.on('typing:status', async (data: any) => {
        const { convId, isTyping } = parseTypingData(data);
        if (convId) await handleTypingEvent(convId, isTyping !== undefined ? isTyping : true);
      });

      // ── Support Chat Center Events ──────────────────────────────────────────

      // Agent sets their active presence / status
      socket.on('support:agent:status', async ({ status }: { status: 'ONLINE' | 'AWAY' | 'BUSY' | 'OFFLINE' }) => {
        try {
          if (socket.data.user?.role !== 'ADMIN') return;
          const permissions = await AdminRbacService.getUserPermissions(userId);
          if (!permissions.has('support:manage')) return;
          const agent = await prisma.supportAgent.findUnique({ where: { adminUserId: userId } });
          if (agent) {
            const isOnline = status !== 'OFFLINE';
            await prisma.supportAgent.update({
              where: { id: agent.id },
              data: {
                status: status as any,
                online: isOnline,
                lastSeenAt: new Date(),
              },
            });
            // Redis presence with 5 min TTL
            await redis.set(`agent:${agent.id}:presence`, status, 300);
            this.io.emit('support:agent:status_changed', {
              agentId: agent.id,
              displayName: agent.displayName,
              status,
              online: isOnline,
            });
            this.io.emit('support:agent:online', {
              agentId: agent.id,
              displayName: agent.displayName,
              isOnline,
            });
          }
        } catch (e) {
          console.error('[Socket.IO] support:agent:status error:', e);
        }
      });

      // Agent heartbeat (refreshes Redis presence without writing DB)
      socket.on('support:agent:heartbeat', async () => {
        try {
          if (socket.data.user?.role !== 'ADMIN') return;
          const permissions = await AdminRbacService.getUserPermissions(userId);
          if (!permissions.has('support:view') && !permissions.has('support:manage')) return;
          const agent = await prisma.supportAgent.findUnique({ where: { adminUserId: userId } });
          if (agent) {
            await redis.set(`agent:${agent.id}:presence`, agent.status, 300);
          }
        } catch (_) {}
      });

      // Join/leave support queue room (for Admin dashboard live updates)
      socket.on('join:support_queue', async () => {
        if (socket.data.user?.role !== 'ADMIN') return;
        try {
          const permissions = await AdminRbacService.getUserPermissions(userId);
          if (permissions.has('support:view') || permissions.has('support:manage')) {
            socket.join('room:support_queue');
          }
        } catch {
          // Fail closed if administrator permissions cannot be checked.
        }
      });

      socket.on('leave:support_queue', () => {
        socket.leave('room:support_queue');
      });

      // Delivery receipts from recipient's authenticated device
      socket.on('message:delivered', async (data: any) => {
        try {
          const inputId = typeof data === 'string' ? null : (data?.conversationId || data?.id)?.toString().trim();
          const messageId = typeof data === 'string' ? data.trim() : data?.messageId?.toString().trim();
          if (!inputId && !messageId) return;

          const whereClause: any = {
            senderId: { not: userId },
            isRead: false,
          };
          if (messageId) {
            whereClause.id = messageId;
          } else if (inputId) {
            whereClause.conversationId = inputId;
          }

          const targetMessages = await prisma.message.findMany({
            where: whereClause,
            take: 100,
          });

          if (targetMessages.length === 0) return;
          const memberships = await prisma.conversationMember.findMany({
            where: {
              conversationId: { in: Array.from(new Set(targetMessages.map((message) => message.conversationId))) },
              userId,
            },
            select: { conversationId: true },
          });
          const memberConversationIds = new Set(memberships.map((membership) => membership.conversationId));

          const now = new Date();
          const nowIso = now.toISOString();

          for (const msg of targetMessages) {
            if (msg.isRead || !memberConversationIds.has(msg.conversationId)) continue;
            let meta: any = {};
            if (msg.metadata) {
              try {
                meta = typeof msg.metadata === 'string' ? JSON.parse(msg.metadata) : msg.metadata;
              } catch (_) {}
            }
            if (!meta.isDelivered) {
              meta.isDelivered = true;
              meta.deliveredAt = nowIso;
              await prisma.message.update({
                where: { id: msg.id },
                data: { metadata: JSON.stringify(meta) },
              });
            }

            const deliveryPayload = {
              conversationId: msg.conversationId,
              messageId: msg.id,
              deliveredToUserId: userId,
              deliveredAt: nowIso,
              deliveryStatus: 'delivered',
            };

            this.emitToUser(msg.senderId, 'message:delivered', deliveryPayload);
            this.emitToUser(msg.senderId, 'messages:delivered', deliveryPayload);
            this.emitToConversation(msg.conversationId, 'message:delivered', deliveryPayload);
          }
        } catch (err) {
          console.error('[Socket.IO] Error handling message:delivered:', err);
        }
      });

      // Messages seen / read receipts
      socket.on('message:seen', async (data: any) => {
        const inputId = typeof data === 'string' ? data.trim() : (data?.conversationId || data?.id)?.toString().trim();
        if (!inputId) return;

        try {
          let baseConvId = inputId;
          let altConvId: string | null = null;
          const supConv = await prisma.supportConversation.findFirst({
            where: { OR: [{ id: inputId }, { conversationId: inputId }] },
            select: { id: true, conversationId: true, requesterId: true, assignedAgent: { select: { adminUserId: true } } },
          });
          if (supConv) {
            baseConvId = supConv.conversationId;
            altConvId = supConv.id;
          }

          const convIds = Array.from(new Set([inputId, baseConvId, ...(altConvId ? [altConvId] : [])]));

          // AUTHORIZATION CHECK: User must be a member of the conversation, or authorized support requester/agent
          const isMember = await prisma.conversationMember.findFirst({
            where: { conversationId: { in: convIds }, userId },
          });
          const userRole = socket.data.user?.role;
          const hasAdminSupportPermission = userRole === 'ADMIN'
            && await this.adminHasAnyPermission(userId, ['support:view', 'support:manage']);
          const isSupportAuth = supConv && (
            supConv.requesterId === userId ||
            supConv.assignedAgent?.adminUserId === userId ||
            hasAdminSupportPermission
          );
          if (!isMember && !isSupportAuth) {
            console.warn(`[Socket.IO] Unauthorized message:seen attempt from user ${userId} for conversation ${inputId}`);
            return;
          }

          await prisma.conversationMember.updateMany({
            where: { conversationId: { in: convIds }, userId },
            data: { lastReadAt: new Date() },
          });

          // Check user's privacy preference for read receipts
          let userReadReceipts = true;
          const userPrefRecord = await prisma.systemSetting.findUnique({
            where: { key: `user_settings_${userId}` },
          });
          if (userPrefRecord?.value) {
            try {
              const parsed = JSON.parse(userPrefRecord.value);
              if (parsed.readReceipts === false) userReadReceipts = false;
            } catch (_) {}
          }

          if (!userReadReceipts) {
            // Privacy setting enforced: do not update message.isRead or emit blue ticks
            markChatNotificationsAsRead(baseConvId, userId).catch((err) =>
              console.error('[Notification Read Error]:', err)
            );
            return;
          }

          await prisma.message.updateMany({
            where: {
              conversationId: { in: convIds },
              senderId: { not: userId },
              isRead: false,
            },
            data: { isRead: true },
          });

          if (supConv) {
            const userRole = socket.data.user?.role;
            const isAgent = hasAdminSupportPermission || (supConv.assignedAgent?.adminUserId === userId);
            const isSeller = userRole === 'SELLER';
            const updateField = isAgent
              ? { unreadAgentCount: 0 }
              : isSeller
              ? { unreadSellerCount: 0 }
              : { unreadCustomerCount: 0 };
            await prisma.supportConversation.update({
              where: { id: supConv.id },
              data: updateField,
            });
          }

          const readPayload = {
            conversationId: inputId,
            baseConversationId: baseConvId,
            altConversationId: altConvId,
            readByUserId: userId,
            userId,
            readAt: new Date().toISOString(),
            deliveryStatus: 'read',
          };

          // Read receipts are delivered exclusively to the sender(s) whose messages were read.
          // Never emit back to the reader themselves or conversation room broadcast.
          const members = await prisma.conversationMember.findMany({
            where: { conversationId: { in: convIds }, userId: { not: userId } },
            select: { userId: true },
          });
          for (const m of members) {
            this.emitToUser(m.userId, 'messages:read', readPayload);
            this.emitToUser(m.userId, 'message:read', readPayload);
            this.emitToUser(m.userId, 'support:messages:read', readPayload);
          }

          // Mark pending chat notifications for this conversation as read
          markChatNotificationsAsRead(baseConvId, userId).catch((err) =>
            console.error('[Notification Read Error]:', err)
          );
        } catch (_) {}
      });

      // Send message via WebSocket
      socket.on('message:send', async (payload: any, ack?: (res: any) => void) => {
        try {
          const { conversationId, attachmentUrl, type = 'text', metadata, clientMessageId } = payload;
          const text = payload.text || payload.content;
          if (!conversationId) {
            if (ack) ack({ error: 'conversationId is required' });
            return;
          }

          if (!this.checkMessageRateLimit(userId)) {
            if (ack) ack({ error: `Message rate limit exceeded. Please slow down.` });
            return;
          }

          if (text && typeof text === 'string' && text.length > 4000) {
            if (ack) ack({ error: 'Message text exceeds the 4,000 character limit' });
            return;
          }
          if ((!text || !text.trim()) && !attachmentUrl && type === 'text') {
            if (ack) ack({ error: 'Cannot send empty message' });
            return;
          }

          // Idempotency check
          if (clientMessageId) {
            const existing = await prisma.message.findUnique({
              where: { clientMessageId },
              include: {
                sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
              },
            });
            if (existing) {
              const existingMeta = existing.metadata ? (typeof existing.metadata === 'string' ? JSON.parse(existing.metadata) : existing.metadata) : null;
              const isDelivered = Boolean(existing.isRead || (existingMeta && (existingMeta.isDelivered || existingMeta.deliveredAt)));
              const norm = {
                id: String(existing.id),
                conversationId: String(existing.conversationId),
                senderId: String(existing.senderId),
                content: existing.text || '',
                type: existing.type || 'text',
                metadata: existingMeta,
                clientMessageId: existing.clientMessageId || null,
                createdAt: existing.createdAt.toISOString(),
                imageUrl: existing.type === 'image' ? existing.attachmentUrl : null,
                fileUrl: existing.type === 'file' ? existing.attachmentUrl : null,
                fileName: existing.type === 'file' ? existing.text : null,
                fileSize: null,
                isRead: Boolean(existing.isRead),
                isDelivered,
                deliveryStatus: existing.isRead ? 'read' : (isDelivered ? 'delivered' : 'sent'),
                deliveredAt: existingMeta?.deliveredAt || null,
                readAt: null,
                reactions: {},
                sender: existing.sender || null,
              };
              if (ack) ack({ success: true, message: norm });
              return;
            }
          }

          const member = await prisma.conversationMember.findUnique({
            where: { conversationId_userId: { conversationId, userId } },
          });
          if (!member) {
            if (ack) ack({ error: 'Unauthorized or not a member' });
            return;
          }

          const blockedMember = await prisma.conversationMember.findFirst({
            where: {
              conversationId,
              blocked: true,
            },
          });
          if (blockedMember) {
            if (ack) ack({ error: 'This conversation is blocked. New messages cannot be sent.' });
            return;
          }

          // Authoritative verification for Product sharing
          let finalMetadata = metadata;
          let validatedType = type;

          const reqProductId = metadata?.productId || metadata?.product_id;
          if (type === 'product' && reqProductId) {
            const verifiedProduct = await verifyProductPayload(reqProductId);
            if (verifiedProduct) {
              finalMetadata = verifiedProduct;
            }
          }

          // Authoritative verification for Order sharing
          const reqOrderId = metadata?.orderId || metadata?.order_id || metadata?.sellerOrderId || metadata?.seller_order_id;
          if (type === 'order' && reqOrderId) {
            const userRecord = await prisma.user.findUnique({
              where: { id: userId },
              select: { role: true },
            });
            const verifiedOrder = await verifyOrderPayload(reqOrderId, userId, userRecord?.role || 'CUSTOMER');
            if (verifiedOrder) {
              finalMetadata = verifiedOrder;
            } else {
              if (ack) ack({ error: 'You do not have permission to share this order' });
              return;
            }
          }

          const metadataStr = finalMetadata ? (typeof finalMetadata === 'string' ? finalMetadata : JSON.stringify(finalMetadata)) : null;

          const allMembers = await prisma.conversationMember.findMany({
            where: { conversationId },
            select: { userId: true },
          });

          let supConvForCheck: any = null;
          try {
            supConvForCheck = await prisma.supportConversation.findFirst({
              where: { OR: [{ id: conversationId }, { conversationId }] },
            });
          } catch (_) {}

          const roomIdsToCheck = Array.from(new Set([conversationId, ...(supConvForCheck ? [supConvForCheck.id, supConvForCheck.conversationId] : [])]));

          const created = await prisma.$transaction(async (tx) => {
            const msg = await tx.message.create({
              data: {
                conversationId,
                senderId: userId,
                type: validatedType,
                text: text || '',
                attachmentUrl: attachmentUrl || null,
                metadata: metadataStr,
                clientMessageId: clientMessageId || null,
                isRead: false,
              },
              include: {
                sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
              },
            });

            await tx.conversation.update({
              where: { id: conversationId },
              data: {
                updatedAt: new Date(),
                lastMessageId: msg.id,
              },
            });

            return msg;
          });

          // Newly sent messages start with 'sent' status (1 gray check).
          // Delivery (2 gray checks) and Read (2 blue checks) are only confirmed by recipient events.
          const norm = {
            id: String(created.id),
            conversationId: String(created.conversationId),
            senderId: String(created.senderId),
            content: created.text || '',
            type: created.type || 'text',
            metadata: metadata,
            clientMessageId: created.clientMessageId || null,
            createdAt: created.createdAt.toISOString(),
            imageUrl: created.type === 'image' ? created.attachmentUrl : null,
            fileUrl: created.type === 'file' ? created.attachmentUrl : null,
            fileName: created.type === 'file' ? created.text : null,
            fileSize: null,
            isRead: false,
            isDelivered: false,
            deliveryStatus: 'sent',
            deliveredAt: null,
            readAt: null,
            reactions: {},
            sender: created.sender || null,
          };

          // Broadcast to conversation room (single canonical event 'message:new')
          this.io.to(`conversation:${conversationId}`).emit('message:new', norm);

          try {
            const supConv = await prisma.supportConversation.findFirst({
              where: { OR: [{ id: conversationId }, { conversationId }] },
            });
            if (supConv) {
              if (supConv.id !== conversationId) {
                this.io.to(`conversation:${supConv.id}`).emit('message:new', norm);
              }
              if (supConv.conversationId !== conversationId) {
                this.io.to(`conversation:${supConv.conversationId}`).emit('message:new', norm);
              }
              if (supConv.requesterId && !this.isUserInConversation(supConv.requesterId, conversationId)) {
                this.io.to(`user:${supConv.requesterId}`).emit('message:new', norm);
              }
            }
          } catch (_) {}

          // Notify members who are NOT currently in the active conversation room
          for (const m of allMembers) {
            if (!this.isUserInConversation(m.userId, conversationId)) {
              this.io.to(`user:${m.userId}`).emit('message:new', norm);
            }
          }

          // Push notifications to offline recipients
          sendChatNotification({
            conversationId,
            senderId: userId,
            messageId: created.id,
            type: validatedType,
            text: text || '',
            metadata: metadata,
          }).catch((err) => console.error('[Notification Error]:', err));

          if (ack) ack({ success: true, message: norm });
        } catch (err: any) {
          console.error('[Socket.IO] message:send error:', err);
          if (ack) ack({ error: err?.message || 'Server error' });
        }
      });

      // Message reaction
      socket.on('message:reaction', async ({ messageId, emoji }: { messageId: string; emoji: string; conversationId?: string }) => {
        try {
          if (!messageId || !emoji) return;

          const msg = await prisma.message.findUnique({
            where: { id: messageId },
            select: { id: true, conversationId: true, metadata: true },
          });

          if (!msg) return;

          const member = await prisma.conversationMember.findUnique({
            where: {
              conversationId_userId: { conversationId: msg.conversationId, userId },
            },
          });
          if (!member) return;

          let meta: any = {};
          if (msg.metadata) {
            try {
              meta = typeof msg.metadata === 'string' ? JSON.parse(msg.metadata) : msg.metadata;
            } catch (_) {
              meta = {};
            }
          }

          if (!meta.reactions || typeof meta.reactions !== 'object') {
            meta.reactions = {};
          }

          const reactions: Record<string, string[]> = meta.reactions;

          if (!Array.isArray(reactions[emoji])) {
            reactions[emoji] = [];
          }

          const existingIndex = reactions[emoji].indexOf(userId);
          if (existingIndex > -1) {
            reactions[emoji].splice(existingIndex, 1);
            if (reactions[emoji].length === 0) {
              delete reactions[emoji];
            }
          } else {
            reactions[emoji].push(userId);
          }

          meta.reactions = reactions;

          await prisma.message.update({
            where: { id: messageId },
            data: { metadata: JSON.stringify(meta) },
          });

          // The stored conversation is authoritative; never route a reaction to a client-selected room.
          const targetConvId = msg.conversationId;
          const payload = {
            messageId,
            emoji,
            userId,
            conversationId: targetConvId,
            reactions,
          };

          this.io.to(`conversation:${targetConvId}`).emit('message:reaction', payload);
          socket.emit('message:reaction', payload);
        } catch (err) {
          console.error('[Socket.IO] message:reaction error:', err);
        }
      });

      // Disconnect handling with multi-socket support and configurable grace period
      socket.on('disconnect', () => {
        backendTelemetry.recordSocketDisconnection();
        const sockets = this.userSockets.get(userId) || [];
        const filtered = sockets.filter((id) => id !== socket.id);
        if (filtered.length > 0) {
          this.userSockets.set(userId, filtered);
          console.log(`[Socket.IO] Socket ${socket.id} disconnected for user ${userId}, remaining active sockets: ${filtered.length}`);
        } else {
          this.userSockets.delete(userId);
          console.log(`[Socket.IO] Last socket disconnected for user ${userId}. Starting ${this.DISCONNECT_GRACE_PERIOD_MS}ms grace period.`);

          if (!isGuest) {
            const timer = setTimeout(async () => {
              this.pendingDisconnectTimers.delete(userId);
              const remainingSockets = this.userSockets.get(userId);
              if (!remainingSockets || remainingSockets.length === 0) {
                console.log(`[Socket.IO] Grace period expired for user ${userId}. Transitioning to OFFLINE.`);
                await this.handleUserOffline(userId);
              }
            }, this.DISCONNECT_GRACE_PERIOD_MS);
            this.pendingDisconnectTimers.set(userId, timer);
          }
        }
      });
    });
  }


  async emitDisputeUpdate(disputeId: string, event: string, data: any, sellerUserId?: string): Promise<void> {
    if (!this.io) return;
    this.io.to(`dispute:${disputeId}`).emit(event, data);
    this.io.to('admin:disputes').emit(event, data);

    let sUserId = sellerUserId || data?.sellerUserId || data?.seller?.userId;
    if (!sUserId && data?.sellerId) {
      try {
        const seller = await prisma.seller.findUnique({
          where: { id: data.sellerId },
          select: { userId: true },
        });
        if (seller) sUserId = seller.userId;
      } catch (_) {}
    }
    if (sUserId) {
      this.io.to(`user:${sUserId}`).emit(event, data);
    }
    if (data?.sellerId) {
      this.io.to(`seller:${data.sellerId}`).emit(event, data);
    }
    if (data?.customerId) {
      this.io.to(`user:${data.customerId}`).emit(event, data);
    }
  }

  emitNotificationBadge(userId: string, unreadCount: number): void {
    if (this.io) {
      this.io.to(`user:${userId}`).emit('notification:badge', { unreadCount });
      this.io.to(`user:${userId}`).emit('notification:unread_count', { unreadCount });
    }
  }

  emitToUser(userId: string, event: string, data: any): void {
    if (this.io) {
      this.io.to(`user:${userId}`).emit(event, data);
      this.io.to(`seller:${userId}`).emit(event, data);
    }
  }

  async emitToOrderParticipants(
    orderId: string,
    events: Array<{ event: string; data: any; adminPermission?: string }>
  ): Promise<void> {
    if (!this.io || !orderId || events.length === 0) return;
    try {
      const order = await prisma.order.findFirst({
        where: { OR: [{ id: orderId }, { orderNumber: orderId }] },
        select: {
          userId: true,
          sellerOrders: { select: { seller: { select: { userId: true } } } },
        },
      });
      if (!order) return;

      const recipients = new Set<string>([
        order.userId,
        ...order.sellerOrders.map((sellerOrder) => sellerOrder.seller?.userId).filter((id): id is string => Boolean(id)),
      ]);
      const adminRecipients = new Map<string, string[]>();
      const adminPermissions = new Set(events.map((item) => item.adminPermission).filter((item): item is string => Boolean(item)));
      for (const permission of adminPermissions) {
        adminRecipients.set(permission, await AdminRbacService.getAdminUserIdsWithPermission(permission));
      }
      for (const { event, data, adminPermission } of events) {
        for (const recipientId of recipients) this.emitToUser(recipientId, event, data);
        if (adminPermission) {
          for (const adminUserId of adminRecipients.get(adminPermission) || []) {
            this.emitToUser(adminUserId, event, data);
          }
        }
      }
    } catch {
      // Failed participant lookup must never fall back to a global broadcast.
    }
  }

  disconnectUser(userId: string): void {
    if (this.io && userId) {
      this.io.in(`user:${userId}`).disconnectSockets(true);
    }
  }

  async emitToAdminsWithPermission(permission: string, event: string, data: any): Promise<void> {
    if (!this.io) return;
    try {
      const adminUserIds = await AdminRbacService.getAdminUserIdsWithPermission(permission);
      for (const adminUserId of adminUserIds) {
        this.emitToUser(adminUserId, event, data);
      }
    } catch (error) {
      console.error(`[Socket.IO] Failed to route ${event} to authorized administrators.`);
    }
  }

  emitToConversation(conversationId: string, event: string, data: any): void {
    if (this.io) {
      this.io.to(`conversation:${conversationId}`).emit(event, data);
      const extraId1 = data?.baseConversationId || data?.message?.baseConversationId;
      if (extraId1 && extraId1 !== conversationId) {
        this.io.to(`conversation:${extraId1}`).emit(event, data);
      }
      const extraId2 = data?.conversationId || data?.message?.conversationId;
      if (extraId2 && extraId2 !== conversationId && extraId2 !== extraId1) {
        this.io.to(`conversation:${extraId2}`).emit(event, data);
      }
      const extraId3 = data?.supportConversationId || data?.message?.supportConversationId;
      if (extraId3 && extraId3 !== conversationId && extraId3 !== extraId1 && extraId3 !== extraId2) {
        this.io.to(`conversation:${extraId3}`).emit(event, data);
      }
    }
  }

  emitToRoom(room: string, event: string, data: any): void {
    if (this.io) {
      this.io.to(room).emit(event, data);
    }
  }

  emitToOrder(orderId: string, event: string, data: any): void {
    if (this.io) {
      this.io.to(`order:${orderId}`).emit(event, data);
    }
  }

  emitOrderStatusUpdate(params: {
    orderId: string;
    orderNumber: string;
    displayOrderNumber?: string;
    sellerOrderId?: string;
    sellerOrderNumber?: string;
    status: string;
    parentStatus?: string;
    version?: number;
    timestamp?: string;
    changedByRole: string;
    customerUserId?: string;
    sellerUserIds?: string[];
    extra?: Record<string, any>;
  }): void {
    if (!this.io) return;
    const {
      orderId,
      orderNumber,
      displayOrderNumber,
      sellerOrderId,
      sellerOrderNumber,
      status,
      parentStatus,
      version = Date.now(),
      timestamp = new Date().toISOString(),
      changedByRole,
      customerUserId,
      sellerUserIds = [],
      extra = {},
    } = params;

    const payload = {
      eventId: randomUUID(),
      orderId,
      orderNumber,
      displayOrderNumber: displayOrderNumber || orderNumber,
      sellerOrderId,
      sellerOrderNumber,
      status,
      parentStatus: parentStatus || status,
      version,
      timestamp,
      changedByRole,
      ...extra,
    };

    const specificEvent = `order:${status.toLowerCase()}`;

    // 1. Emit to order rooms (orderId, orderNumber, displayOrderNumber, sellerOrderId, sellerOrderNumber)
    this.io.to(`order:${orderId}`).emit('order:status', payload);
    this.io.to(`order:${orderId}`).emit(specificEvent, payload);
    if (orderNumber && orderNumber !== orderId) {
      this.io.to(`order:${orderNumber}`).emit('order:status', payload);
      this.io.to(`order:${orderNumber}`).emit(specificEvent, payload);
    }
    if (displayOrderNumber && displayOrderNumber !== orderId && displayOrderNumber !== orderNumber) {
      this.io.to(`order:${displayOrderNumber}`).emit('order:status', payload);
      this.io.to(`order:${displayOrderNumber}`).emit(specificEvent, payload);
    }
    if (sellerOrderId && sellerOrderId !== orderId) {
      this.io.to(`order:${sellerOrderId}`).emit('order:status', payload);
      this.io.to(`order:${sellerOrderId}`).emit(specificEvent, payload);
    }
    if (sellerOrderNumber && sellerOrderNumber !== sellerOrderId) {
      this.io.to(`order:${sellerOrderNumber}`).emit('order:status', payload);
      this.io.to(`order:${sellerOrderNumber}`).emit(specificEvent, payload);
    }

    // 2. Emit to Customer's private room
    if (customerUserId) {
      redis.del(`order_summary:${customerUserId}`).catch(() => {});
      this.io.to(`user:${customerUserId}`).emit('order:status', payload);
      this.io.to(`user:${customerUserId}`).emit(specificEvent, payload);
      this.io.to(`user:${customerUserId}`).emit('order:summary_updated', {
        orderId,
        orderNumber,
        status: payload.parentStatus,
        timestamp,
      });
    }

    // 3. Emit to all associated Seller private rooms
    for (const sUserId of sellerUserIds) {
      if (sUserId) {
        this.io.to(`user:${sUserId}`).emit('order:status', payload);
        this.io.to(`user:${sUserId}`).emit(specificEvent, payload);
        this.io.to(`user:${sUserId}`).emit('seller:order_updated', payload);
        if (status === 'PENDING' || status === 'CONFIRMED') {
          this.io.to(`user:${sUserId}`).emit('seller:new_order', payload);
          this.io.to(`user:${sUserId}`).emit('order:created', payload);
        }
      }
    }

    // 4. Emit to Admin orders room
    this.io.to('admin:orders').emit('order:status', payload);
    this.io.to('admin:orders').emit(specificEvent, payload);
    this.io.to('admin:dashboard').emit('admin:order_count_updated', { status, orderId });
  }

  emitGlobal(event: string, data: any): void {
    if (this.io) {
      if (event === 'support:queue:updated' || event === 'support:conversation:created') {
        this.io.to('room:support_queue').emit(event, data);
        return;
      }
      this.io.emit(event, data);
    }
  }
}
