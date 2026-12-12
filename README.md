# QuickPoll (React + Node/Express + PostgreSQL + Redis + Nginx + GHCR CI/CD)

A lightweight real-time polling app designed for container orchestration and CI/CD pipelines.

## Architecture
- **Nginx**: Single entry point on port `80` routing `/api/*` to Node backend and `/*` to React static build.
- **PostgreSQL**: Durable storage for poll metadata (`polls`) and options (`poll_options`).
- **Redis**: High-speed live vote counters (`HINCRBY`) with automatic cache warming from PostgreSQL if expired.
- **GitHub Actions**: Builds and pushes `quickpoll-backend` and `quickpoll-frontend` images to `ghcr.io` on every push to `main`.

## Local Run (Build from source)
```bash
docker compose up --build -d
```
Open `http://localhost` in your browser.

## Production Run (Pull from GHCR)
1. Replace `<github-username>` in `docker-compose.yml` with your lowercase GitHub username.
2. Push this repo to `main` on GitHub so Actions publishes the images to GHCR.
3. On your server:
```bash
docker compose pull
docker compose up -d
```
