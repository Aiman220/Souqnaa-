# ==============================================================================
# SOUQNAA — UNIFIED PRODUCTION MULTI-STAGE DOCKERFILE
# Consolidates:
#   1. Public Node.js Marketplace API (0.0.0.0:$PORT, default 4000)
#   2. Internal Python FastAPI ML Recommendation Engine (127.0.0.1:8001 ONLY)
# Supervised independently with graceful shutdown via supervisord.
# ==============================================================================

# --- Stage 1: Node.js Builder (TypeScript -> dist/, Prisma Client) ---
FROM node:20-bookworm-slim AS node-builder

WORKDIR /usr/src/app

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
COPY tsconfig.json ./
COPY tsconfig.ml-cli.json ./
COPY prisma ./prisma/

RUN npm ci && npx prisma generate

COPY src ./src
COPY scripts/ml-artifact-cli.ts ./scripts/ml-artifact-cli.ts
RUN npm run build

# --- Stage 2: Production Runner (Node.js + isolated Python ML venv + Supervisor) ---
FROM node:20-bookworm-slim AS runner

WORKDIR /usr/src/app

# Install runtime dependencies only (Debian glibc gives prebuilt wheels for numpy/scipy/sklearn/pandas)
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-venv supervisor curl openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Create isolated Python virtualenv and install ML inference/training dependencies
COPY recommendations/requirements.txt /tmp/ml-requirements.txt
RUN python3 -m venv /opt/ml-venv \
    && /opt/ml-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/ml-venv/bin/pip install --no-cache-dir -r /tmp/ml-requirements.txt \
    && rm -f /tmp/ml-requirements.txt

# Production runtime environment (no secrets baked into image)
ENV NODE_ENV=production \
    ENV=production \
    PORT=4000 \
    REC_ML_HOST=127.0.0.1 \
    REC_ML_PORT=8001 \
    REC_ML_URL=http://127.0.0.1:8001 \
    REC_ML_TRAIN_ON_BOOT=false \
    REC_ML_RETRAIN_INTERVAL_HOURS=0 \
    PYTHON_PATH=/opt/ml-venv/bin/python \
    OPENBLAS_NUM_THREADS=1 \
    OMP_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Install production Node.js dependencies only; copy pre-generated Prisma client from node-builder
# (`prisma` CLI is a devDependency, so running `npx prisma generate` in runner would fetch from npm)
COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=node-builder /usr/src/app/node_modules/.prisma ./node_modules/.prisma

# Copy compiled Node.js API and static brand assets
COPY --from=node-builder /usr/src/app/dist ./dist
COPY assets ./assets

# Copy Python ML engine code (API + training scripts ONLY; never bake local data/models/secrets)
COPY recommendations/api ./recommendations/api
COPY recommendations/training ./recommendations/training
COPY recommendations/requirements.txt ./recommendations/requirements.txt

# Copy Supervisor configuration
COPY supervisord.conf /etc/supervisor/conf.d/souqna.conf

# Create runtime directories writable by non-root `node` user
RUN mkdir -p ./uploads/branding ./recommendations/data ./recommendations/models /tmp/supervisor \
    && chown -R node:node /usr/src/app /opt/ml-venv /tmp/supervisor /etc/supervisor/conf.d/souqna.conf

# Non-root execution
USER node

# Only expose the public Node.js port; Python 127.0.0.1:8001 stays strictly internal
EXPOSE 4000

# Combined readiness probe verifies Node.js HTTP server + PostgreSQL + internal Python ML health
HEALTHCHECK --interval=30s --timeout=6s --start-period=25s --retries=3 \
  CMD node -e "const p=process.env.PORT||4000;require('http').get('http://127.0.0.1:'+p+'/ready',r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>process.exit(r.statusCode===200?0:1))}).on('error',()=>process.exit(1))"

# Run Supervisor as PID 1 for independent process restart and graceful SIGTERM forwarding
CMD ["/usr/bin/supervisord", "-c", "/etc/supervisor/conf.d/souqna.conf"]
