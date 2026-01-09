# Backend Dockerfile
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY tsconfig.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY src ./src

# Build TypeScript
RUN npm run build

# Production stage
FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --only=production

# Copy built files from builder
COPY --from=builder /app/dist ./dist

# Create database directory (will be mounted as volume)
RUN mkdir -p /app/database

# Expose port
EXPOSE 7002

# Set environment variables
ENV NODE_ENV=production
ENV PORT=7002

# Start the application
CMD ["node", "dist/index.js"]

