// Small additions to x8rr/movies (MIT licence), applied when Goop builds its Movies service:
//  1. Keep the subtitle files that sources provide (they were dropped), so Goop can show them.
//  2. Add genre lists and "discover" browsing, using the same TMDB key.
//  3. Add trailers (YouTube videos TMDB lists for a title).
// If the upstream code has changed so a step no longer fits, that step is skipped with a warning
// and the build carries on with the original code.
import { readFileSync, writeFileSync } from 'node:fs';

function patch(file, find, replace, what) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(replace)) return console.log('already patched: ' + what);
  if (!text.includes(find)) return console.warn('WARNING: could not add ' + what + ' (upstream code changed)');
  writeFileSync(file, text.replace(find, replace));
  console.log('patched: ' + what);
}

patch('src/pstream.js',
  '    ...(Object.keys(headers).length ? { headers } : {}),\n  };',
  '    ...(Object.keys(headers).length ? { headers } : {}),\n' +
  '    // Goop: keep subtitles (WebVTT or SRT files) for the player.\n' +
  '    ...(Array.isArray(stream.captions) && stream.captions.length\n' +
  '      ? { captions: stream.captions.filter((c) => c && c.url).slice(0, 20).map((c) => ({ url: c.url, type: c.type, language: c.language })) }\n' +
  '      : {}),\n  };',
  'subtitles');

patch('src/routes/stream.js',
  'router.get("/movie/:id", async (req, res) => {',
  '// Goop: genre lists and browsing by genre.\n' +
  'router.get("/genres/:type", async (req, res) => {\n' +
  '  if (!["movie", "tv"].includes(req.params.type)) return res.status(400).json({ error: "movie or tv" });\n' +
  '  res.json(await tmdb(`/genre/${req.params.type}/list`));\n' +
  '});\n' +
  'router.get("/discover/:type", async (req, res) => {\n' +
  '  if (!["movie", "tv"].includes(req.params.type)) return res.status(400).json({ error: "movie or tv" });\n' +
  '  const genre = String(req.query.genre || "").replace(/[^0-9,]/g, "");\n' +
  '  res.json(await tmdb(`/discover/${req.params.type}`, { with_genres: genre || undefined, sort_by: "popularity.desc", page: req.query.page, include_adult: false }));\n' +
  '});\n\n' +
  'router.get("/movie/:id", async (req, res) => {',
  'genre browsing');

patch('src/routes/stream.js',
  'router.get("/movie/:id", async (req, res) => {',
  '// Goop: trailers and clips on YouTube for a movie or show.\n' +
  'router.get("/videos/:type/:id", async (req, res) => {\n' +
  '  if (!["movie", "tv"].includes(req.params.type) || !/^\\d{1,9}$/.test(req.params.id)) return res.status(400).json({ error: "movie or tv and a number" });\n' +
  '  let d; try { d = await tmdb(`/${req.params.type}/${req.params.id}/videos`); } catch { return res.status(502).json({ error: "Trailers are not available right now." }); }\n' +
  '  const list = (d && d.results || []).filter((v) => v.site === "YouTube" && /^[\\w-]{11}$/.test(v.key));\n' +
  '  const rank = (v) => (v.type === "Trailer" ? 0 : v.type === "Teaser" ? 1 : 2) + (v.official ? 0 : 0.5);\n' +
  '  res.json({ videos: list.sort((a, b) => rank(a) - rank(b)).slice(0, 8).map((v) => ({ key: v.key, name: String(v.name || "").slice(0, 120), type: v.type })) });\n' +
  '});\n\n' +
  'router.get("/movie/:id", async (req, res) => {',
  'trailers');
