FROM node:22-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 SECURE_COOKIE=1 DB_FILE=/data/hesabat.db
EXPOSE 3000
CMD ["node", "server.js"]
