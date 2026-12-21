FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY api/ api/
COPY web/ web/
COPY public/ public/
COPY vite.config.js index.html ./
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26-bookworm-slim
WORKDIR /app
LABEL org.opencontainers.image.source="https://github.com/jeremyjpj0916/KongaReborn" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=1337
COPY --from=build /app/node_modules node_modules/
COPY --from=build /app/dist dist/
COPY api/ api/
COPY app.js package.json LICENSE ./
USER node
EXPOSE 1337
CMD ["node","app.js"]
