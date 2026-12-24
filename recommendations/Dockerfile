# ==============================================================================
# SOUQNA — ML RECOMMENDATION INFERENCE & RETRAINING SERVICE (Render Production)
# ==============================================================================
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ENV=production \
    NODE_ENV=production \
    REC_ML_HOST=0.0.0.0 \
    PORT=8008

WORKDIR /app

# Create non-root runtime user
RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser

COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

COPY api ./api
COPY training ./training

# Writable runtime dirs for fresh real-DB training artifacts (never baked synthetic data)
RUN mkdir -p /app/data /app/models && chown -R appuser:appgroup /app

USER appuser

EXPOSE 8008

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os, urllib.request; p = os.getenv('PORT', '8008'); urllib.request.urlopen(f'http://127.0.0.1:{p}/health', timeout=3)" || exit 1

CMD ["sh", "-c", "uvicorn main:app --app-dir api --host 0.0.0.0 --port ${PORT:-8008} --workers 1"]
