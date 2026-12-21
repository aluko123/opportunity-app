# Build from the opportunity-app folder (the image needs the shared packages):
#   docker build -f batch-read-payload/Dockerfile -t batch-read-payload .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY rules-engine/package.json rules-engine/
COPY batch-read-payload/package.json batch-read-payload/
RUN npm ci --workspace shared --workspace rules-engine --workspace batch-read-payload --include-workspace-root
COPY shared shared
COPY rules-engine rules-engine
COPY batch-read-payload batch-read-payload
RUN npm run build --workspace shared && npm run build --workspace rules-engine && npm run build --workspace batch-read-payload

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# Set at runtime by Azure: APP_PROFILE (dev or prod), CC_API_KEY, DATABASE_URL, SERVICE_BUS_NAMESPACE, ANTHROPIC_API_KEY, CONTACT_EMAIL.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY rules-engine/package.json rules-engine/
COPY batch-read-payload/package.json batch-read-payload/
RUN npm ci --omit=dev --workspace shared --workspace rules-engine --workspace batch-read-payload
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/rules-engine/dist rules-engine/dist
COPY --from=build /app/batch-read-payload/dist batch-read-payload/dist
# The API definition (output schema), the examples and the skill file are read at run time. Replace the skill file without a code change.
COPY batch-read-payload/config batch-read-payload/config
COPY batch-read-payload/skills batch-read-payload/skills
USER node
CMD ["node", "batch-read-payload/dist/main.js"]
