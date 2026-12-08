# tenant-arena — project rules

A practice backend for a platform where many online stores share one system
(interview question 20: multi-tenant flash sale).

- This is a learning project built one step at a time from a guide. Only build what the
  current step asks for. Never add features from later steps.
- Some code is intentionally broken so it can be load-tested and then fixed. Code marked
  "INTENTIONALLY BROKEN" must stay broken until a step says to fix it.
- Use plain SQL with the pg library. No ORM.
- ES modules (import/export), Node 26.
- Ports: API 3100, Postgres 5433, Redis 6380.
- Start and stop processes with scripts/proc.sh once it exists. Stop processes by PID only.
  Never use pkill or killall.
- Don't run git commit or git push. The user commits themselves.
- Command-line environment variables must override .env values.
