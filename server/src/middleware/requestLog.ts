import type { RequestHandler } from 'express';

/**
 * S6: one line per finished request, for the load test and for explaining a slow or failing demo.
 * Method, path, status and time only: no query string (search terms), body, cookie or user, so
 * nothing personal or secret reaches the log. Health checks are left out, as uptime monitors call
 * them every minute.
 */
export function requestLog(write: (line: string) => void = console.log): RequestHandler {
  return (req, res, next) => {
    if (req.path === '/api/health') return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      write(`[req] ${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${ms.toFixed(0)}ms`);
    });
    next();
  };
}
