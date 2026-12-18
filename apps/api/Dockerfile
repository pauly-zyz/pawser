# Pawser API (REST + MCP + x402). Build context: repository root.
FROM node:22-bookworm-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NODE_ENV=production
RUN corepack enable
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/runtime/package.json packages/runtime/
COPY packages/browser/package.json packages/browser/
COPY packages/payments/package.json packages/payments/
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/ca pnpm install --frozen-lockfile --filter @pawser/api... --prod=false
COPY packages packages
COPY apps/api apps/api
RUN cd apps/api && DATABASE_URL=postgresql://build/unused pnpm exec prisma generate
WORKDIR /app/apps/api
EXPOSE 4000
# Apply pending migrations, then start. Node runs the TypeScript sources directly
# (built-in type stripping, Node >= 22.18).
CMD ["sh", "-c", "pnpm exec prisma migrate deploy && exec node src/main.ts"]
