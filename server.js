/**
 * server.js
 *
 * - Exposes GET /api/search?q=your+query
 * - If BING_API_KEY env var exists, queries Bing Web Search API (recommended)
 * - Otherwise uses DuckDuckGo HTML scraping fallback (for demo only)
 *
 * SECURITY / IMPORTANT NOTES:
 * - For production, use a paid, terms-compliant search API (Bing, SerpAPI, etc.)
 * - Scraping search engine HTML can violate TOS and break anytime.
 * - Protect your API key; don't embed it in frontend.
 */

require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio'); // only used in fallback
const NodeCache = require('node-cache');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const cors = require('cors');

const app = express();
const cache = new NodeCache({ stdTTL: 60 * 60 }); // cache results for 1 hour

const PORT = process.env.PORT || 3000;
const BING_API_KEY = process.env.BING_API_KEY || "";
const BING_ENDPOINT = process.env.BING_ENDPOINT || 'https://api.bing.microsoft.com/v7.0/search';

app.use(helmet());
app.use(cors()); // adjust origin in production
app.use(express.json());
app.use(express.static('public')); // serve frontend

// rate limiting to avoid abuse
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30, // max requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, slow down.' }
});

app.use('/api/', apiLimiter);

/**
 * sanitizeQuery - very small sanitizer for demonstration
 * (Do NOT treat this as complete)
 */
function sanitizeQuery(q) {
  if (!q || typeof q !== 'string') return '';
  // collapse whitespace and strip control chars
  return q.replace(/[\u0000-\u001F]+/g, ' ').trim();
}

/**
 * parseDuckDuckGo - very simple scraper for demonstration only.
 * DuckDuckGo's HTML structure can change; fallback may break.
 */
async function ddgSearch(query) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await axios.get(url, {
    headers: {
      'User-Agent': 'search-proxy-demo/1.0 (+https://example.com)'
    },
    timeout: 10000
  });

  const $ = cheerio.load(res.data);
  const results = [];

  // DuckDuckGo fallback: find result links and text. This is fragile.
  $('a.result__a, a.result-link').each((i, el) => {
    const title = $(el).text().trim();
    const href = $(el).attr('href');
    if (href) {
      results.push({
        title,
        link: href,
        snippet: $(el).closest('.result').find('.result__snippet').text().trim() || ''
      });
    }
  });

  // As a fallback, if no results found, try alternative selectors
  if (results.length === 0) {
    $('a').each((i, el) => {
      const href = $(el).attr('href');
      const title = $(el).text().trim();
      if (href && title && href.startsWith('http')) {
        results.push({ title, link: href, snippet: '' });
      }
    });
  }

  return results.slice(0, 20);
}

/**
 * bingSearch - use Bing Web Search API v7
 * Requires BING_API_KEY in env.
 */
async function bingSearch(query) {
  const res = await axios.get(BING_ENDPOINT, {
    headers: {
      'Ocp-Apim-Subscription-Key': BING_API_KEY
    },
    params: {
      q: query,
      count: 10,
      mkt: 'en-US'
    },
    timeout: 10000
  });

  // map response to unified output
  const webPages = res.data?.webPages?.value || [];
  return webPages.map(item => ({
    title: item.name,
    link: item.url,
    snippet: item.snippet,
    displayUrl: item.displayUrl
  }));
}

app.get('/api/search', async (req, res) => {
  try {
    const rawQ = req.query.q;
    const q = sanitizeQuery(rawQ);
    if (!q) return res.status(400).json({ error: 'Missing query parameter q' });

    const cacheKey = `search:${q}:${BING_API_KEY ? 'bing' : 'ddg'}`;
    const cached = cache.get(cacheKey);
    if (cached) return res.json({ fromCache: true, results: cached });

    let results;
    if (BING_API_KEY) {
      // Recommended path
      try {
        results = await bingSearch(q);
      } catch (err) {
        console.error('Bing API error, falling back to DDG (if allowed):', err.message);
        // if Bing fails and no good reason, optionally fall back
        results = await ddgSearch(q);
      }
    } else {
      // Fallback scraping (demo only)
      results = await ddgSearch(q);
    }

    cache.set(cacheKey, results, 60 * 30); // 30 minutes TTL override
    res.json({ fromCache: false, results });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Search failed', details: err.message });
  }
});

// basic health
app.get('/api/health', (req, res) => res.json({ status: 'ok', time: Date.now() }));

app.listen(PORT, () => {
  console.log(`Search proxy running on http://localhost:${PORT} (mode: ${BING_API_KEY ? 'Bing API' : 'DuckDuckGo fallback'})`);
});
