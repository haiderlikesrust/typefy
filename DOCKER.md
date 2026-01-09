# Docker Deployment Guide

This guide explains how to deploy the Keyboard Tek application using Docker on your VPS.

## Prerequisites

- Docker installed on your VPS
- Docker Compose installed
- Environment variables configured

## Port Configuration

- **Frontend**: Port 7001
- **Backend**: Port 7002

## Setup Instructions

### 1. Environment Variables

Create a `.env` file in the `backend` directory with your configuration:

```bash
cd backend
cp env.example .env
# Edit .env with your actual values
```

Required environment variables:
- `OPENAI_API_KEY` - Your OpenAI API key
- `HELIUS_API_KEY` - Your Helius API key
- `SOLANA_PRIVATE_KEY` - Your Solana private key (base58 or JSON array)
- `SOLANA_NETWORK` - Network (devnet/mainnet)
- `PORT` - Backend port (7002)
- `FRONTEND_URL` - Frontend URL (e.g., `http://your-domain.com:7001` or `http://localhost:7001`)
- `ADMIN_SECRET` - Admin secret for admin routes

**Note**: The prize pool is automatically determined from the reward wallet balance, so no `PRIZE_POOL_SOL` variable is needed.

### 2. Frontend Environment Variables

The frontend needs to know the backend URL. Update the `NEXT_PUBLIC_API_URL` in `docker-compose.yml` or set it as an environment variable:

```yaml
environment:
  - NEXT_PUBLIC_API_URL=http://your-domain.com:7002
```

**Important**: If your frontend is accessed from outside the VPS, use your VPS's public IP or domain name instead of `localhost`.

### 3. Build and Run

From the project root directory:

```bash
# Build and start both services
docker-compose up -d

# View logs
docker-compose logs -f

# View logs for specific service
docker-compose logs -f backend
docker-compose logs -f frontend
```

### 4. Stop Services

```bash
# Stop services
docker-compose down

# Stop and remove volumes
docker-compose down -v
```

### 5. Rebuild After Changes

```bash
# Rebuild and restart
docker-compose up -d --build

# Rebuild specific service
docker-compose up -d --build frontend
docker-compose up -d --build backend
```

## Network Configuration

Both services are on the same Docker network (`keyboard-tek-network`), so they can communicate using service names:
- Frontend can reach backend at `http://backend:7002` (internal)
- External access uses the mapped ports (7001 and 7002)

## Health Checks

Both services include health checks:
- Backend: `http://localhost:7002/health`
- Frontend: `http://localhost:7001`

## Database Persistence

The database is stored in `backend/database/` and is mounted as a volume to persist data across container restarts.

## Troubleshooting

### Check if containers are running
```bash
docker-compose ps
```

### Check container logs
```bash
docker-compose logs backend
docker-compose logs frontend
```

### Access container shell
```bash
docker-compose exec backend sh
docker-compose exec frontend sh
```

### Restart a specific service
```bash
docker-compose restart backend
docker-compose restart frontend
```

## Production Considerations

1. **Reverse Proxy**: Consider using Nginx or Traefik as a reverse proxy in front of your services
2. **SSL/TLS**: Use Let's Encrypt for HTTPS certificates
3. **Firewall**: Ensure ports 7001 and 7002 are open in your firewall
4. **Environment Variables**: Never commit `.env` files to version control
5. **Resource Limits**: Add resource limits in docker-compose.yml for production

Example Nginx configuration:
```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://localhost:7001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

