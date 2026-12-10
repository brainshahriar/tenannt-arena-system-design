#!/usr/bin/env bash
# Crash test. Start it the moment the Postman "03 Durability" run starts:
#   bash scripts/chaos.sh
# kill -9 = an instant crash: no SIGTERM handler runs, nothing gets to clean up.
# Then run: node scripts/check-durability.js

set -u
cd "$(dirname "$0")/.." || exit 1
mkdir -p results

ts() { date '+%H:%M:%S'; }

# kill -9 the PID in .pids/<name>.pid, but only if that PID is really running our script.
crash() {
  local name=$1 script=$2 file=".pids/$1.pid" pid cmd
  if [ ! -f "$file" ]; then
    echo "$(ts)  $name: no PID file, is it running? (bash scripts/proc.sh start $name)"
    return 1
  fi
  pid=$(cat "$file")
  cmd=$(ps -p "$pid" -o command= 2>/dev/null)
  case "$cmd" in
    *"$script"*)
      kill -9 "$pid"
      echo "$(ts)  $name: CRASHED with kill -9 (pid $pid)"
      ;;
    *)
      echo "$(ts)  $name: pid $pid isn't running $script, not killing anything"
      return 1
      ;;
  esac
}

# Start time for check-durability.js (UTC, ISO 8601).
date -u '+%Y-%m-%dT%H:%M:%SZ' > results/.chaos-start
echo "$(ts)  chaos started, start time saved to results/.chaos-start"

echo "$(ts)  sleeping 20 s..."
sleep 20
crash publisher src/outbox-publisher.js
echo "$(ts)  publisher is down for 5 s (orders keep coming, events wait in the outbox)"
sleep 5
echo "$(ts)  $(bash scripts/proc.sh start publisher)"

echo "$(ts)  sleeping 10 s..."
sleep 10
crash worker src/worker.js
echo "$(ts)  worker is down for 5 s (events wait in Redis and in its processing list)"
sleep 5
echo "$(ts)  $(bash scripts/proc.sh start worker)"

echo "$(ts)  chaos finished. When Postman ends, run: node scripts/check-durability.js"
