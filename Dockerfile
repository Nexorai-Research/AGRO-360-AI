# One image for every Node process (api, worker, web server, one-off tools). The command is chosen in infra/aws/compose.yml.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY . .
