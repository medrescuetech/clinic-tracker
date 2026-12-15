// CJS entry point for LiteSpeed Passenger (lsnode.js requires the startup
// file synchronously, which fails on ESM with top-level await).
import('./server/index.js').catch((err) => {
  console.error('[FATAL] Failed to start server:', err);
  process.exit(1);
});
