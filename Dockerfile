FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY project.json ./
COPY server ./server
COPY client ./client
COPY agent ./agent
COPY scripts ./scripts
COPY deployments ./deployments
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server/index.js"]
