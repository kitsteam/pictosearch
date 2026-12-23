import express from 'express';

const API = 'https://api.arasaac.org/api';
const IMAGES = 'https://static.arasaac.org/images';
const ARASAAC_ORIGINS = [new URL(API).origin, new URL(IMAGES).origin];
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;

const LANGUAGE = /^[a-z]{2,3}$/;
const PICTOGRAM_ID = /^\d{1,9}$/;
const IDENTIFIER_FILE = /^(classroom|health|health_color|library|office)_[0-9a-f]{6}\.png$/;
const MAX_SEARCH_LENGTH = 100;

// The only query parameters that reach ARASAAC, with every value the app sends.
const IMAGE_OPTIONS = {
  download: ['false'],
  color: ['true', 'false'],
  resolution: ['500', '2500'],
  skin: ['white', 'black', 'assian', 'mulatto', 'aztec'],
  hair: ['brown', 'blonde', 'red', 'black', 'gray', 'darkGray', 'darkBrown'],
};

const SECURITY_HEADERS = {
  // The browser may load data from this server only. The UI library injects
  // inline styles.
  'Content-Security-Policy': [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; '),
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
};

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}

function check(isValid) {
  if (!isValid) throw httpError(400);
}

function imageQuery(query) {
  const params = new URLSearchParams();
  for (const [name, allowed] of Object.entries(IMAGE_OPTIONS)) {
    if (query[name] === undefined) continue;
    check(allowed.includes(query[name]));
    params.set(name, query[name]);
  }
  return params;
}

/**
 * Builds the web server: the static app plus the ARASAAC calls the app needs.
 *
 * Each call is a new request that contains nothing from the browser except the
 * validated values in its URL. Only the response body goes back to the browser.
 */
export function createApp({ staticDir, fetch = globalThis.fetch }) {
  // When ARASAAC answers with a redirect, the server makes the next request
  // itself, and only to ARASAAC. The browser never sees a redirect.
  async function request(url) {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let target = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(target, { redirect: 'manual', signal });
      if (response.ok) return response;
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (response.status === 404) throw httpError(404);
      if (response.status < 300 || response.status > 399 || !location) break;
      target = new URL(location, target);
      if (!ARASAAC_ORIGINS.includes(target.origin)) break;
    }
    throw httpError(502);
  }

  async function sendJson(res, path) {
    const data = await (await request(`${API}${path}`)).json();
    res.set('Cache-Control', 'private, max-age=3600').json(data);
  }

  async function sendPng(res, url) {
    const image = Buffer.from(await (await request(url)).arrayBuffer());
    res.set('Cache-Control', 'private, max-age=86400').type('png').send(image);
  }

  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set(SECURITY_HEADERS);
    next();
  });

  app.param('language', (req, res, next, value) => {
    check(LANGUAGE.test(value));
    next();
  });
  app.param('id', (req, res, next, value) => {
    check(PICTOGRAM_ID.test(value));
    next();
  });

  app.get('/arasaac/api/keywords/:language', (req, res) =>
    sendJson(res, `/keywords/${req.params.language}`));

  app.get('/arasaac/api/pictograms/:language/new/100', (req, res) =>
    sendJson(res, `/pictograms/${req.params.language}/new/100`));

  app.get('/arasaac/api/pictograms/:language/search/:text', async (req, res) => {
    const { language, text } = req.params;
    // A URL parser resolves the segments "." and ".." to another path.
    check(text.length <= MAX_SEARCH_LENGTH && text !== '.' && text !== '..');
    try {
      await sendJson(res, `/pictograms/${language}/search/${encodeURIComponent(text)}`);
    } catch (error) {
      if (error.status !== 404) throw error;
      // ARASAAC answers 404 when a search finds nothing.
      res.json([]);
    }
  });

  app.get('/arasaac/api/pictograms/:language/:id', (req, res) =>
    sendJson(res, `/pictograms/${req.params.language}/${req.params.id}`));

  app.get('/arasaac/api/pictograms/:id', (req, res) =>
    sendPng(res, `${API}/pictograms/${req.params.id}?${imageQuery(req.query)}`));

  app.get('/arasaac/images/identifiers/:file', (req, res) => {
    check(IDENTIFIER_FILE.test(req.params.file));
    return sendPng(res, `${IMAGES}/identifiers/${req.params.file}`);
  });

  app.use(express.static(staticDir, { redirect: false }));

  app.use((req, res, next) => next(httpError(404)));

  // The log names the error only, because the URL can contain a search term.
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status >= 400 && error.status < 500 ? error.status : 502;
    if (status === 502) console.error('ARASAAC request failed:', error.cause?.code ?? error.name);
    res.status(status).set('Cache-Control', 'no-store').end();
  });

  return app;
}
