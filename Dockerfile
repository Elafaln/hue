FROM node:22-slim
WORKDIR /app
COPY server.js db.js package.json index.html styles.css script.js ./
COPY pages ./pages
ENV NODE_ENV=production
CMD ["node", "server.js"]
