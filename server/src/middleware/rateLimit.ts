import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from '../config.js';
import { sharedStore } from '../lib/rateLimitStore.js';
import { SESSION_COOKIE } from './session.js';

const message = (msg: string) => ({ error: { code: 'RATE_LIMITED', message: msg } });
const WINDOW_MS = 15 * 60 * 1000;

/**
 * Requests that are not signed in, per address. It runs before the session is loaded, so a refused
 * request never reaches the database, and a request that turns out to be signed in is given back.
 * Requests carrying a session cookie are counted apart from those without one: a crowd of Guests
 * behind one campus address cannot shut out its signed-in users, and forged cookies are still limited.
 * It always counts in memory, so on Vercel each copy of the API counts apart: asking the database
 * would undo the point of refusing early.
 */
export const guestLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: config.guestRateLimit,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req) => req.user !== undefined,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}|${req.cookies?.[SESSION_COOKIE] ? 'session' : 'guest'}`,
  message: message('Too many requests. Please wait a minute and try again.'),
});

/**
 * NFR-S1: failed sign-ins per address over all emails, so one address cannot try a common password
 * on every account. Used with `loginLimiter`, which protects each single account more tightly.
 */
export const loginAddressLimiter = rateLimit({
  store: sharedStore('loginAddress'),
  windowMs: WINDOW_MS,
  limit: config.loginMaxAttemptsPerAddress,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: message('Too many failed sign-in attempts from your network. Please wait 15 minutes and try again.'),
});

/**
 * NFR-S1: failed sign-ins are limited per address and email. Only wrong credentials (401) count:
 * a refusal such as "confirm your email" or "agree to the policy" guesses nothing, and Google
 * sign-ins carry no email, so counting those would lock out everyone behind one campus address.
 */
export const loginLimiter = rateLimit({
  store: sharedStore('login'),
  windowMs: WINDOW_MS,
  limit: config.loginMaxAttempts,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return `${ipKeyGenerator(req.ip ?? '')}|${email}`;
  },
  message: message('Too many failed sign-in attempts. Please wait 15 minutes and try again.'),
});

/** Wrong current passwords on a signed-in account, so a session left open cannot be used to guess it. */
export const passwordChangeLimiter = rateLimit({
  store: sharedStore('passwordChange'),
  windowMs: WINDOW_MS,
  limit: config.loginMaxAttempts,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: message('Too many failed attempts. Please wait 15 minutes and try again.'),
});

/** Invites say whether an address has an account, so they get the same throttle as register, per signed-in user. */
export const inviteLimiter = rateLimit({
  store: sharedStore('invite'),
  windowMs: WINDOW_MS,
  limit: config.inviteRateLimit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: message('Too many invitations. Please wait a few minutes and try again.'),
});

/** Per signed-in user, so one account cannot flood the Admin queue. */
export const reportLimiter = rateLimit({
  store: sharedStore('report'),
  windowMs: WINDOW_MS,
  limit: config.reportRateLimit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: message('Too many reports. Please wait a few minutes and try again.'),
});

/** Per signed-in user, against comment spam. */
export const commentLimiter = rateLimit({
  store: sharedStore('comment'),
  windowMs: WINDOW_MS,
  limit: config.commentRateLimit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: message('Too many comments. Please wait a few minutes and try again.'),
});

/** Per signed-in user, so one account cannot flood others with requests. */
export const contactLimiter = rateLimit({
  store: sharedStore('contact'),
  windowMs: WINDOW_MS,
  limit: config.contactRateLimit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: message('Too many contact requests. Please wait a few minutes and try again.'),
});

/** Per signed-in user, against message flooding. */
export const messageLimiter = rateLimit({
  store: sharedStore('message'),
  windowMs: WINDOW_MS,
  limit: config.messageRateLimit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: message('Too many messages. Please wait a few minutes and try again.'),
});

/** Registration, resend and password-reset requests, which trigger emails. */
export const authEmailLimiter = rateLimit({
  store: sharedStore('authEmail'),
  windowMs: WINDOW_MS,
  limit: config.authRateLimit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: message('Too many requests. Please wait a few minutes and try again.'),
});
