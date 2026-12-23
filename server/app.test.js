// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';

const arasaac = vi.fn();
let server;
let base;

const redirectTo = (location) => new Response(null, { status: 302, headers: { location } });
const requestedUrls = () => arasaac.mock.calls.map(([url]) => String(url));

beforeAll(async () => {
  const staticDir = mkdtempSync(join(tmpdir(), 'pictosearch-'));
  writeFileSync(join(staticDir, 'index.html'), '<title>PictoSearch</title>');
  mkdirSync(join(staticDir, 'assets'));
  server = createApp({ staticDir, fetch: arasaac }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => server.close());

beforeEach(() => {
  arasaac.mockReset();
  vi.spyOn(console, 'error').mockClear().mockImplementation(() => {});
});

describe('requests to ARASAAC', () => {
  it.each([
    ['/arasaac/api/keywords/de', 'https://api.arasaac.org/api/keywords/de'],
    ['/arasaac/api/pictograms/de/new/100', 'https://api.arasaac.org/api/pictograms/de/new/100'],
    ['/arasaac/api/pictograms/de/2239', 'https://api.arasaac.org/api/pictograms/de/2239'],
    ['/arasaac/api/pictograms/de/search/gr%C3%BCn%2Fblau%3Fa', 'https://api.arasaac.org/api/pictograms/de/search/gr%C3%BCn%2Fblau%3Fa'],
    ['/arasaac/api/pictograms/2239?color=true&skin=white&email=a%40example.com', 'https://api.arasaac.org/api/pictograms/2239?color=true&skin=white'],
    ['/arasaac/images/identifiers/health_color_ffeb3b.png', 'https://static.arasaac.org/images/identifiers/health_color_ffeb3b.png'],
  ])('maps %s', async (path, target) => {
    arasaac.mockResolvedValue(new Response('{}'));
    expect((await fetch(base + path)).status).toBe(200);
    expect(requestedUrls()).toEqual([target]);
  });

  it('contain nothing from the browser request', async () => {
    arasaac.mockResolvedValue(new Response('{}'));
    await fetch(`${base}/arasaac/api/keywords/de`, {
      headers: { cookie: 's=secret', authorization: 'Bearer x', referer: 'https://example.com', 'x-forwarded-for': '192.0.2.1' },
    });
    const [, options] = arasaac.mock.calls[0];
    expect(Object.keys(options).sort()).toEqual(['redirect', 'signal']);
  });

  it.each([
    '/arasaac/api/keywords/de-DE',
    '/arasaac/api/pictograms/de/abc',
    '/arasaac/api/pictograms/2239?resolution=9999',
    '/arasaac/api/pictograms/2239?color=true&color=false',
    '/arasaac/api/pictograms/%E0',
    `/arasaac/api/pictograms/de/search/${'a'.repeat(101)}`,
    '/arasaac/images/identifiers/other.png',
  ])('are not made for the invalid %s', async (path) => {
    arasaac.mockResolvedValue(new Response('{}'));
    expect((await fetch(base + path)).status).toBe(400);
    expect(arasaac).not.toHaveBeenCalled();
  });

  it.each(['/arasaac/apifoo', '/arasaac/api/materials/de', '/arasaac/api/pictograms/de/new/5'])('are not made for the unknown %s', async (path) => {
    expect((await fetch(base + path)).status).toBeGreaterThanOrEqual(400);
    expect(arasaac).not.toHaveBeenCalled();
  });

  it('are not made for other methods', async () => {
    expect((await fetch(`${base}/arasaac/api/keywords/de`, { method: 'POST', body: 'x' })).status).toBe(404);
    expect(arasaac).not.toHaveBeenCalled();
  });
});

describe('responses to the browser', () => {
  it('contain no ARASAAC header', async () => {
    arasaac.mockResolvedValue(new Response('{"words":["Hund"]}', {
      headers: { 'set-cookie': 'id=1', etag: '"tracking"', link: '<https://example.com>; rel=preload', refresh: '5', nel: '{}', 'x-powered-by': 'Express' },
    }));
    const response = await fetch(`${base}/arasaac/api/keywords/de`);
    expect(await response.json()).toEqual({ words: ['Hund'] });
    expect(response.headers.get('etag')).not.toBe('"tracking"');
    expect([...response.headers.keys()].sort()).toEqual([
      'cache-control', 'connection', 'content-length', 'content-security-policy', 'content-type',
      'date', 'etag', 'keep-alive', 'referrer-policy', 'x-content-type-options', 'x-frame-options',
    ]);
  });

  it('contain the image after a redirect within ARASAAC', async () => {
    arasaac
      .mockResolvedValueOnce(redirectTo('https://static.arasaac.org/pictograms/2239/2239_500.png'))
      .mockResolvedValueOnce(new Response('png'));
    const response = await fetch(`${base}/arasaac/api/pictograms/2239`);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(await response.text()).toBe('png');
  });

  it.each(['https://example.com/x.png', 'http://static.arasaac.org/x.png'])('are a 502 after a redirect to %s', async (location) => {
    arasaac.mockResolvedValue(redirectTo(location));
    const response = await fetch(`${base}/arasaac/api/pictograms/2239`, { redirect: 'manual' });
    expect(response.status).toBe(502);
    expect(response.headers.get('location')).toBeNull();
    expect(arasaac).toHaveBeenCalledTimes(1);
  });

  it('are a 502 after too many redirects', async () => {
    arasaac.mockImplementation(async () => redirectTo('https://api.arasaac.org/api/loop'));
    expect((await fetch(`${base}/arasaac/api/pictograms/2239`)).status).toBe(502);
    expect(arasaac).toHaveBeenCalledTimes(4);
  });

  it('are an empty list when a search finds nothing', async () => {
    arasaac.mockResolvedValue(new Response('[]', { status: 404 }));
    const response = await fetch(`${base}/arasaac/api/pictograms/de/search/xyz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['an error status', async () => new Response('secret details', { status: 500 })],
    ['invalid JSON', async () => new Response('<html>')],
  ])('are an empty 502 after %s', async (_, answer) => {
    arasaac.mockImplementation(answer);
    const response = await fetch(`${base}/arasaac/api/pictograms/de/search/privat`);
    expect(response.status).toBe(502);
    expect(await response.text()).toBe('');
    expect(JSON.stringify(console.error.mock.calls)).not.toContain('privat');
  });

  it('are a 404 without a redirect or a log entry for a folder', async () => {
    expect((await fetch(`${base}/assets`, { redirect: 'manual' })).status).toBe(404);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('serve the app', async () => {
    expect(await (await fetch(base)).text()).toContain('PictoSearch');
  });
});
