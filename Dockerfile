# Builds the API and web interface into one image.
FROM node:20-alpine
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --omit=dev
COPY backend ./backend
COPY database ./database
COPY frontend ./frontend
ENV NODE_ENV=production \
    LOCAL_STORAGE_DIR=/data/storage \
    PORT=4000
RUN mkdir -p /data/storage
WORKDIR /app/backend
EXPOSE 4000
CMD ["node", "src/index.js"]
