#!/bin/sh
# Self-signed certificate for serving the app over HTTPS on the local network.
cd "$(dirname "$0")" && mkdir -p cert
IP=$(ipconfig getifaddr en0 2>/dev/null || hostname -I | awk '{print $1}')
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout cert/key.pem -out cert/cert.pem \
  -subj "/CN=undertone" -addext "subjectAltName=IP:$IP,IP:127.0.0.1,DNS:localhost" 2>/dev/null
echo "certificate made for $IP"
