#!/usr/bin/env bash
set -euo pipefail

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install Docker and Docker Compose first."
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo ".env created. Edit ADMIN_PASSWORD and notification settings, then run this script again."
  exit 0
fi

docker compose up -d --build

echo "Website Monitor Agent started on port 3000."
