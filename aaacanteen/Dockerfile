# One image: builds the React app, then runs the API which also serves the built app.
FROM node:22-bookworm-slim AS web
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app/backend
ENV NODE_ENV=production PORT=4000 FRONTEND_DIST=/app/frontend/dist
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
COPY --from=web /app/frontend/dist /app/frontend/dist
RUN mkdir -p uploads
EXPOSE 4000
# Apply database migrations, then start the server.
CMD ["sh", "-c", "npx drizzle-kit migrate && npx tsx src/server.ts"]
