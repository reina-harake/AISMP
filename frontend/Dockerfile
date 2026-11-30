# 1) build the React app
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm install --verbose --no-audit --no-fund --fetch-timeout=120000 --fetch-retries=10
COPY . .
RUN npm run build

# 2) serve it with nginx; /api is forwarded to the backend container
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
