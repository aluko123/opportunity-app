# Build from the opportunity-app folder (the image needs the shared package):
#   docker build -f batch-read-payload/Dockerfile -t batch-read-payload .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY batch-read-payload/package.json batch-read-payload/
RUN npm ci --workspace shared --workspace batch-read-payload --include-workspace-root
COPY shared shared
COPY batch-read-payload batch-read-payload
RUN npm run build --workspace shared && npm run build --workspace batch-read-payload

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# APP_PROFILE (dev or prod), CC_API_KEY, DATABASE_URL and SERVICE_BUS_NAMESPACE are supplied at runtime by Azure.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY batch-read-payload/package.json batch-read-payload/
RUN npm ci --omit=dev --workspace shared --workspace batch-read-payload
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/batch-read-payload/dist batch-read-payload/dist
USER node
CMD ["node", "batch-read-payload/dist/main.js"]
