# Local fictional demo images. Never deploy this development-mode API publicly.
# The build script resolves one base digest for both targets.
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS base
WORKDIR /opt/medcore
ENV NODE_ENV=development \
    NEXT_TELEMETRY_DISABLED=1 \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PUPPETEER_SKIP_DOWNLOAD=true
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global --no-audit --no-fund pnpm@9.15.9 \
    && npm cache clean --force

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/types/package.json ./packages/types/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN SCARF_ANALYTICS=false pnpm install --frozen-lockfile --prod=false
COPY packages/types/ ./packages/types/
COPY infra/offline-image-smoke.cjs ./infra/

FROM dependencies AS backend-tools
# Keep Chromium and its sandbox package; no unsafe browser launch switches.
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium chromium-sandbox fonts-liberation fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

FROM backend-tools AS backend
COPY backend/ ./backend/
# The dummy build-only URL cannot contact a database. Generate from the checked-in schema.
RUN --network=none sha256sum pnpm-lock.yaml > /tmp/medcore-lock.sha256 \
    && DATABASE_URL=postgresql://build:build@127.0.0.1:1/medcore pnpm --filter @medcore/backend db:generate \
    && pnpm --filter @medcore/backend build \
    && sha256sum -c /tmp/medcore-lock.sha256 \
    && rm /tmp/medcore-lock.sha256 \
    && install -d -m 0700 -o node -g node /var/lib/medcore/attachments
ENV NODE_ENV=development \
    MEDCORE_CHROME_PATH=/usr/bin/chromium \
    MEDCORE_ATTACHMENT_DIR=/var/lib/medcore/attachments \
    PAYMENT_STRIPE_MODE=offline \
    PAYMENT_RAZORPAY_MODE=offline \
    PAYMENT_DEMO_MODE=true \
    AUTH_EMAIL_PROVIDER=offline \
    NOTIFICATION_BREVO_DEMO_FALLBACK=false \
    NOTIFICATION_EMAIL_PROVIDER=offline \
    NOTIFICATION_SMS_PROVIDER=offline \
    NOTIFICATION_DEMO_MODE=true
WORKDIR /opt/medcore/backend
USER node
CMD ["node", "dist/main.js"]

FROM dependencies AS frontend
COPY frontend/ ./frontend/
# The existing transport permits only the exact loopback origin for this build.
ENV NODE_ENV=production \
    NEXT_PUBLIC_MEDCORE_LOCAL_DEMO=true
RUN --network=none sha256sum pnpm-lock.yaml > /tmp/medcore-lock.sha256 \
    && pnpm --filter @medcore/frontend build \
    && sha256sum -c /tmp/medcore-lock.sha256 \
    && rm /tmp/medcore-lock.sha256 \
    && rm -rf frontend/.next/cache \
    && install -d -o node -g node frontend/.next/cache
WORKDIR /opt/medcore/frontend
USER node
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3000"]
