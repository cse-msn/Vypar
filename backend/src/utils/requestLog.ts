import { randomUUID } from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import morgan from 'morgan';

/**
 * Request logging that never writes bearer secrets to the logs (OWASP Logging Cheat Sheet:
 * "never log session ids, access tokens, passwords…").
 *
 * Public invoice links carry their access token in the URL path (`/bill/<token>`,
 * `/api/public/invoices/<token>[/pdf]`). Anyone who could read raw access logs could replay an active
 * link, so paths are logged as route templates and token-like query values are masked. Each request
 * gets a request id (echoed in `X-Request-Id`) so a log line can still be tied to a specific call.
 */

/** Path patterns whose dynamic segment is a secret, with the template logged in its place. */
const SECRET_PATHS: { re: RegExp; template: string }[] = [
  { re: /^\/api\/public\/invoices\/[^/?#]+\/pdf/i, template: '/api/public/invoices/:token/pdf' },
  { re: /^\/api\/public\/invoices\/[^/?#]+/i, template: '/api/public/invoices/:token' },
  { re: /^\/bill\/[^/?#]+/i, template: '/bill/:token' },
];

/** Query keys whose values must never be logged. */
const SECRET_QUERY_KEY = /token|otp|signature|secret|password|key|auth/i;

/** Redact a URL path (+ query) for logging. Exported for tests. */
export function redactUrl(url: string | undefined): string {
  if (!url) return '-';
  const qIndex = url.indexOf('?');
  let path = qIndex === -1 ? url : url.slice(0, qIndex);
  const query = qIndex === -1 ? '' : url.slice(qIndex + 1);

  for (const { re, template } of SECRET_PATHS) {
    if (re.test(path)) {
      path = path.replace(re, template);
      break;
    }
  }

  if (!query) return path;
  const safeQuery = query
    .split('&')
    .map((pair) => {
      const [k] = pair.split('=');
      return SECRET_QUERY_KEY.test(decodeSafe(k)) ? `${k}=[redacted]` : pair;
    })
    .join('&');
  return `${path}?${safeQuery}`;
}

/** Redact a full referrer URL (origin kept, path/query redacted). Exported for tests. */
export function redactReferrer(ref: string | undefined): string {
  if (!ref) return '-';
  try {
    const u = new URL(ref);
    return `${u.origin}${redactUrl(u.pathname + u.search)}`;
  } catch {
    return '[unparseable]';
  }
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,100}$/;

/** Assign a request id (reusing a well-formed upstream one) and echo it back to the client. */
export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  const id = incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
  (req as Request & { id?: string }).id = id;
  res.setHeader('X-Request-Id', id);
  next();
}

morgan.token('id', (req) => (req as Request & { id?: string }).id ?? '-');
morgan.token('safe-url', (req) => redactUrl((req as Request).originalUrl ?? req.url));
morgan.token('safe-referrer', (req) => redactReferrer(req.headers.referer ?? req.headers.referrer?.toString()));

/** Production format: like "combined", but with a request id and redacted url/referrer. */
const PROD_FORMAT =
  ':id :remote-addr [:date[iso]] ":method :safe-url HTTP/:http-version" :status :res[content-length] :response-time ms ":safe-referrer" ":user-agent"';
const DEV_FORMAT = ':method :safe-url :status :response-time ms - :res[content-length] [:id]';

export function requestLogger(isProd: boolean) {
  return morgan(isProd ? PROD_FORMAT : DEV_FORMAT);
}
