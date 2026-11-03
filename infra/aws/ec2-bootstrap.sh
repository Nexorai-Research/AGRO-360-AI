#!/usr/bin/env bash
# One-time setup on a fresh Ubuntu 24.04 EC2 instance:  sudo bash ec2-bootstrap.sh http://<ELASTIC_IP>
set -euo pipefail
PUBLIC_URL="${1:?usage: ec2-bootstrap.sh http://<public-ip-or-domain>}"
APP_DIR=/opt/agro360

# 2 GB swap: the box has 1 GB RAM and runs PostgreSQL, Redis, Keycloak and the Node processes.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update
apt-get install -y ca-certificates curl
curl -fsSL https://get.docker.com | sh
usermod -aG docker ubuntu

mkdir -p "$APP_DIR" && chown ubuntu:ubuntu "$APP_DIR"
echo "PUBLIC_URL=$PUBLIC_URL" > "$APP_DIR/.env"
chown ubuntu:ubuntu "$APP_DIR/.env"
echo "ready: $APP_DIR (PUBLIC_URL=$PUBLIC_URL). Log out and back in so the docker group applies."
