import express, { type RequestHandler } from 'express';
import { HttpError } from '../lib/errors.js';

const unreadable = () => new HttpError(400, 'BAD_REQUEST', 'The request could not be read.');
const parseJson = express.json({ limit: '100kb' });

/**
 * Reads a JSON body. The parser's own errors carry a `type`, which the error handler knows; damaged
 * compressed data arrives as a bare decompression error, so it is turned into a 400 here.
 */
export const jsonBody: RequestHandler = (req, res, next) => {
  parseJson(req, res, (err?: unknown) => {
    const { status, type } = (err ?? {}) as { status?: number; type?: string };
    next(status === 400 && !type ? unreadable() : err);
  });
};

/** Walks a parsed body with its own stack, because deeply nested JSON would overflow a recursive one. */
function hasNullCharacter(body: unknown): boolean {
  const stack = [body];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string' && value.includes('\u0000')) return true;
    if (value && typeof value === 'object') for (const inner of Object.values(value)) stack.push(inner);
  }
  return false;
}

/** Postgres text cannot hold a null character, so any query given one fails. No real request contains one. */
export const refuseNullCharacters: RequestHandler = (req, _res, next) => {
  if (req.originalUrl.includes('%00') || hasNullCharacter(req.body)) throw unreadable();
  next();
};
