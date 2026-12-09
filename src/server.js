// Order API: Express 5 on PORT (3100).
import 'dotenv/config';
import express from 'express';
import { pool } from './db.js';
import { healthRouter } from './routes/health.js';
import { productsRouter } from './routes/products.js';
import { ordersRouter } from './routes/orders.js';
import { debugRouter } from './routes/debug.js';
import { strategy } from './inventory/index.js';

const PORT = Number(process.env.PORT ?? 3100);
const app = express();
app.use(express.json());

// One log line per request: method, path, status, duration in ms.
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
});

app.use(healthRouter);
app.use(productsRouter);
app.use(ordersRouter);
app.use(debugRouter);

// Unknown routes get JSON too, not Express's HTML page.
app.use((req, res) => {
  res.status(404).json({ error: 'not found' });
});

// The single error handler. Express 5 sends errors thrown in async handlers here.
app.use((err, req, res, next) => {
  console.error(err.stack);
  const status = err.status ?? err.statusCode ?? 500;
  res.status(status).json({ error: status >= 500 ? 'internal server error' : err.message });
});

const server = app.listen(PORT, () => {
  console.log(`api listening on port ${PORT} (pid ${process.pid}), inventory strategy: ${strategy}`);
});

// proc.sh stop sends SIGTERM: finish in-flight requests, then close the pool.
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down');
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
});
