#!/bin/sh
# Started as root: give the data folder to the node user (uid 1000), then run boot as that user.
# Started with --user: run boot as that user directly (the data folder must be writable by it).
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p "${AINBOX_DATA:-/data}"
  chown -R node:node "${AINBOX_DATA:-/data}"
  exec su-exec node node /app/boot/src/main.ts
fi
exec node /app/boot/src/main.ts
