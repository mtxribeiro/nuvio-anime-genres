const express = require('express');
const cors = require('cors');

const TMDB_API_KEY = process.env.TMDB_API_KEY;
const LANGUAGE = process.env.LANGUAGE || 'pt-BR';
const PORT = process.env.PORT || 7000;
const PAGE_SIZE = 20;
const CACHE_TTL_MS = 60 * 60 * 1000;

if (!TMDB_API_KEY) {
  console.error('Defina a variável de ambiente TMDB_API_KEY.');
  process.exit(1);
}

const SERIES_GENRES = {
  'Action & Adventure': 10759,
  Animation: 16,
  Comedy: 35,
  Crime: 80,
  Documentary: 99,
  Drama: 18,
  Family: 10751,
  Kids: 10762,
  Mystery: 9648,
  News: 10763,
  Reality: 10764,
  'Sci-Fi & Fantasy': 10765,
  Soap: 10766,
  Talk: 10767,
  'War & Politics': 10768,
  Western: 37
};

const MOVIE_GENRES = {
  Action: 28,
  Adventure: 12,
  Animation: 16,
  Comedy: 35,
  Crime: 80,
  Documentary: 99,
  Drama: 18,
  Family: 10751,
  Fantasy: 14,
  History: 36,
  Horror: 27,
  Music: 10402,
  Mystery: 9648,
  Romance: 10749,
  'Science Fiction': 878,
  Thriller: 53,
  War: 10752,
  Western: 37
};

const GENRES_BY_TYPE = {
  series: SERIES_GENRES,
  movie: MOVIE_GENRES
};

const KIND_BY_TYPE = {
  series: 'tv',
  movie: 'movie'
};

const ANIME_GENRE = 'Anime';
const ANIMATION_ID = 16;

const manifest = {
  id: 'community.nexa.animegenres',
  version: '1.0.0',
  name: 'Gêneros com Anime',
  description: 'Catálogos de séries e filmes do TMDB com o gênero Anime no filtro de gêneros.',
  resources: ['catalog'],
  types: ['series', 'movie'],
  catalogs: [
    {
      type: 'series',
      id: 'genres',
      name: 'Séries (com Anime)',
      extra: [
        { name: 'genre', options: [ANIME_GENRE, ...Object.keys(SERIES_GENRES)], isRequired: false },
        { name: 'skip', isRequired: false }
      ]
    },
    {
      type: 'movie',
      id: 'genres',
      name: 'Filmes (com Anime)',
      extra: [
        { name: 'genre', options: [ANIME_GENRE, ...Object.keys(MOVIE_GENRES)], isRequired: false },
        { name: 'skip', isRequired: false }
      ]
    }
  ]
};

async function tmdb(path, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }

  const headers = { Accept: 'application/json' };
  if (TMDB_API_KEY.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${TMDB_API_KEY}`;
  } else {
    url.searchParams.set('api_key', TMDB_API_KEY);
  }

  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`TMDB respondeu ${response.status} em ${path}`);
  }
  return response.json();
}

const imdbCache = new Map();

async function getImdbId(kind, tmdbId) {
  const key = `${kind}:${tmdbId}`;
  if (imdbCache.has(key)) {
    return imdbCache.get(key);
  }
  try {
    const data = await tmdb(`/${kind}/${tmdbId}/external_ids`);
    const imdbId = data.imdb_id || null;
    imdbCache.set(key, imdbId);
    return imdbId;
  } catch (error) {
    return null;
  }
}

const catalogCache = new Map();

function buildDiscoverParams(type, genre, page) {
  const params = {
    language: LANGUAGE,
    sort_by: 'popularity.desc',
    include_adult: false,
    'vote_count.gte': 50,
    page
  };

  if (genre === ANIME_GENRE) {
    params.with_genres = ANIMATION_ID;
    params.with_original_language = 'ja';
  } else if (genre && GENRES_BY_TYPE[type][genre]) {
    params.with_genres = GENRES_BY_TYPE[type][genre];
  }

  return params;
}

async function fetchCatalog(type, genre, skip) {
  const cacheKey = `${type}|${genre || ''}|${skip}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.time < CACHE_TTL_MS) {
    return cached.metas;
  }

  const kind = KIND_BY_TYPE[type];
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const data = await tmdb(`/discover/${kind}`, buildDiscoverParams(type, genre, page));

  const metas = await Promise.all(
    data.results.map(async (item) => {
      if (!item.poster_path) {
        return null;
      }
      const imdbId = await getImdbId(kind, item.id);
      if (!imdbId) {
        return null;
      }
      const date = item.release_date || item.first_air_date || '';
      return {
        id: imdbId,
        type,
        name: item.title || item.name,
        poster: `https://image.tmdb.org/t/p/w500${item.poster_path}`,
        background: item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : undefined,
        description: item.overview || undefined,
        releaseInfo: date ? date.slice(0, 4) : undefined,
        imdbRating: item.vote_average ? item.vote_average.toFixed(1) : undefined
      };
    })
  );

  const result = metas.filter(Boolean);
  catalogCache.set(cacheKey, { time: Date.now(), metas: result });
  return result;
}

function parseExtra(raw) {
  if (!raw) {
    return {};
  }
  const params = new URLSearchParams(decodeURIComponent(raw));
  return Object.fromEntries(params.entries());
}

async function catalogHandler(req, res) {
  const { type, id } = req.params;

  if (id !== 'genres' || !GENRES_BY_TYPE[type]) {
    return res.status(404).json({ metas: [] });
  }

  const extra = parseExtra(req.params.extra);
  const skip = Number.parseInt(extra.skip, 10) || 0;

  try {
    const metas = await fetchCatalog(type, extra.genre, skip);
    res.setHeader('Cache-Control', 'max-age=3600');
    res.json({ metas });
  } catch (error) {
    console.error(error.message);
    res.json({ metas: [] });
  }
}

const app = express();
app.use(cors());

app.get('/', (req, res) => {
  res.type('text/plain').send('Addon Gêneros com Anime ativo. Instale no Nuvio usando /manifest.json');
});

app.get('/manifest.json', (req, res) => {
  res.json(manifest);
});

app.get('/catalog/:type/:id.json', catalogHandler);
app.get('/catalog/:type/:id/:extra.json', catalogHandler);

app.listen(PORT, () => {
  console.log(`Addon rodando em http://localhost:${PORT}/manifest.json`);
});
