FROM node:22-slim
WORKDIR /app
COPY server.js package.json index.html styles.css script.js ./
ENV NODE_ENV=production
CMD ["node", "server.js"]
