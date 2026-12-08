// Shared Postgres connection pool for the API.
// 20 connections, shared by ALL stores. Remember this number: Step 11 is about it.
import 'dotenv/config'; // never overrides variables already set on the command line
import pg from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 20,
});

// An idle client losing its connection must not crash the process.
pool.on('error', (err) => console.error('pg pool error:', err.message));
