#!/bin/sh
set -eu
exec node /app/dist/cucumber/src/runner/main.js "$@"
