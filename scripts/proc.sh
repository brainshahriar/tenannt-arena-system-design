#!/usr/bin/env bash
# Start / stop the project's Node processes by PID.
#
#   bash scripts/proc.sh <start|stop|restart> <api|publisher|worker|all>
#
# Output goes to logs/<name>.log, the PID to .pids/<name>.pid.
# Your whole environment is passed through, so this overrides .env:
#   PORT=3200 bash scripts/proc.sh start api
# Stops only the exact PID this script started. Never pkill / killall.

set -u
cd "$(dirname "$0")/.." || exit 1
mkdir -p logs .pids

usage() {
  echo "usage: bash scripts/proc.sh <start|stop|restart> <api|publisher|worker|all>" >&2
  exit 2
}

script_for() {
  case "$1" in
    api)       echo "src/server.js" ;;
    publisher) echo "src/outbox-publisher.js" ;;
    worker)    echo "src/worker.js" ;;
    *)         return 1 ;;
  esac
}

# Port the API will use: command-line env first, then .env, then 3100.
api_port() {
  if [ -n "${PORT:-}" ]; then echo "$PORT"; return; fi
  local p=""
  [ -f .env ] && p=$(grep -E '^PORT=' .env | tail -n 1 | cut -d= -f2 | tr -d '"'"'"' \r')
  echo "${p:-3100}"
}

# Prints the PID if .pids/<name>.pid points at a live process running OUR script.
# A stale file (process gone, or PID reused by another program) is removed, so we
# can never signal a process we didn't start.
running_pid() {
  local name=$1 file=".pids/$1.pid" pid cmd
  [ -f "$file" ] || return 1
  pid=$(cat "$file")
  cmd=$(ps -p "$pid" -o command= 2>/dev/null)
  case "$cmd" in
    *"$(script_for "$name")"*) echo "$pid"; return 0 ;;
  esac
  rm -f "$file"
  return 1
}

start() {
  local name=$1 script pid port i
  script=$(script_for "$name")
  if [ ! -f "$script" ]; then
    echo "$name: $script doesn't exist yet, skipping"
    return 0
  fi
  if pid=$(running_pid "$name"); then
    echo "$name: already running (pid $pid)"
    return 0
  fi

  echo "=== $(date '+%Y-%m-%d %H:%M:%S') starting $name ===" >> "logs/$name.log"
  nohup node "$script" >> "logs/$name.log" 2>&1 &
  pid=$!
  echo "$pid" > ".pids/$name.pid"

  if [ "$name" != "api" ]; then
    echo "$name: started (pid $pid), log: logs/$name.log"
    return 0
  fi

  # API: wait until /health answers, at most 10 seconds.
  port=$(api_port)
  for i in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f ".pids/$name.pid"
      echo "$name: exited during startup. Last lines of logs/$name.log:" >&2
      tail -n 15 "logs/$name.log" >&2
      return 1
    fi
    if curl -sf "http://localhost:$port/health" > /dev/null 2>&1; then
      echo "$name: started (pid $pid) on port $port, log: logs/$name.log"
      return 0
    fi
    sleep 0.2
  done
  echo "$name: started (pid $pid) but /health did not answer within 10s; see logs/$name.log" >&2
  return 1
}

stop() {
  local name=$1 pid i
  if ! pid=$(running_pid "$name"); then
    echo "$name: not running"
    return 0
  fi
  kill -TERM "$pid" 2>/dev/null
  for i in $(seq 1 25); do                      # up to 5 seconds
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f ".pids/$name.pid"
      echo "$name: stopped (pid $pid)"
      return 0
    fi
    sleep 0.2
  done
  kill -KILL "$pid" 2>/dev/null
  rm -f ".pids/$name.pid"
  echo "$name: did not stop within 5s, sent SIGKILL (pid $pid)"
}

[ $# -eq 2 ] || usage
action=$1
target=$2

case "$target" in
  all)                  names="api publisher worker" ;;
  api|publisher|worker) names=$target ;;
  *)                    usage ;;
esac

status=0
for name in $names; do
  case "$action" in
    start)   start "$name" || status=1 ;;
    stop)    stop "$name" || status=1 ;;
    restart) stop "$name"; start "$name" || status=1 ;;
    *)       usage ;;
  esac
done
exit $status
