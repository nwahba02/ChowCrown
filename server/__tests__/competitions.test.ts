import { vi, describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import supertest from 'supertest';
import competitionRoutes from '../routes/competitions.js';

vi.mock('../db.js', () => ({
  db: {
    competitions: { list: vi.fn(), findById: vi.fn() },
    restaurants:  { listByCompetition: vi.fn(), findById: vi.fn() },
    votes:        { getByCompetition: vi.fn() },
  },
}));

vi.mock('../cache.js', () => ({
  cacheGet: vi.fn().mockReturnValue(null),
  cacheSet: vi.fn(),
}));

import { db } from '../db.js';
import { cacheGet, cacheSet } from '../cache.js';

const app = express();
app.use(express.json());
app.use('/api/competitions', competitionRoutes);

const request = supertest(app);

beforeEach(() => vi.clearAllMocks());

const COMPETITION = {
  id: 'c1', title: 'Best Burger', category: 'Burgers', city: 'LA',
  quarter: 'Q1 2026', description: '', image: '', active: true, createdAt: '',
};

describe('GET /api/competitions', () => {
  it('only returns active competitions', async () => {
    vi.mocked(db.competitions.list).mockResolvedValue([
      COMPETITION,
      { ...COMPETITION, id: 'c2', active: false },
    ]);

    const res = await request.get('/api/competitions');
    expect(res.status).toBe(200);
    expect(res.body.competitions).toHaveLength(1);
    expect(res.body.competitions[0].id).toBe('c1');
  });
});

describe('GET /api/competitions/:id', () => {
  it('returns 404 when the competition does not exist', async () => {
    vi.mocked(db.competitions.findById).mockResolvedValue(null);
    const res = await request.get('/api/competitions/missing');
    expect(res.status).toBe(404);
  });

  it('returns the competition when found', async () => {
    vi.mocked(db.competitions.findById).mockResolvedValue(COMPETITION);
    const res = await request.get('/api/competitions/c1');
    expect(res.status).toBe(200);
    expect(res.body.competition).toMatchObject({ id: 'c1' });
  });
});

describe('GET /api/competitions/:id/restaurants', () => {
  it('returns 404 when the competition does not exist', async () => {
    vi.mocked(db.competitions.findById).mockResolvedValue(null);
    const res = await request.get('/api/competitions/missing/restaurants');
    expect(res.status).toBe(404);
  });

  it('returns restaurants for an existing competition', async () => {
    vi.mocked(db.competitions.findById).mockResolvedValue(COMPETITION);
    vi.mocked(db.restaurants.listByCompetition).mockResolvedValue([
      { id: 'r1', name: 'Burger Barn', dish: '', competitionId: 'c1', location: 'Downtown', city: 'LA', description: '', image: '', active: true },
    ]);

    const res = await request.get('/api/competitions/c1/restaurants');
    expect(res.status).toBe(200);
    expect(res.body.restaurants).toHaveLength(1);
  });
});

describe('GET /api/competitions/:id/restaurants/:restaurantId', () => {
  const INACTIVE_RESTAURANT = {
    id: 'r1', name: 'Burger Barn', dish: '', competitionId: 'c1',
    location: 'Downtown', city: 'LA', description: '', image: '', active: false,
  };

  it('returns the restaurant even when inactive (post-redeem lookup must not filter by active)', async () => {
    vi.mocked(db.restaurants.findById).mockResolvedValue(INACTIVE_RESTAURANT);
    const res = await request.get('/api/competitions/c1/restaurants/r1');
    expect(res.status).toBe(200);
    expect(res.body.restaurant).toMatchObject({ id: 'r1', active: false });
  });

  it('returns 404 when the restaurant does not exist', async () => {
    vi.mocked(db.restaurants.findById).mockResolvedValue(null);
    const res = await request.get('/api/competitions/c1/restaurants/missing');
    expect(res.status).toBe(404);
  });

  it('returns 404 when the restaurant belongs to a different competition', async () => {
    vi.mocked(db.restaurants.findById).mockResolvedValue({ ...INACTIVE_RESTAURANT, competitionId: 'other' });
    const res = await request.get('/api/competitions/c1/restaurants/r1');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/competitions/:id/results', () => {
  it('averages each vote across its own criteria, then averages across votes per restaurant', async () => {
    vi.mocked(db.votes.getByCompetition).mockResolvedValue([
      { id: 'v1', tokenId: 't1', competitionId: 'c1', restaurantId: 'r1', scores: { flavor: 10, value: 6 }, notes: '', raffleEmail: null, submittedAt: '' }, // avg 8
      { id: 'v2', tokenId: 't2', competitionId: 'c1', restaurantId: 'r1', scores: { flavor: 8, value: 4 }, notes: '', raffleEmail: null, submittedAt: '' },  // avg 6
      { id: 'v3', tokenId: 't3', competitionId: 'c1', restaurantId: 'r2', scores: { flavor: 9 }, notes: '', raffleEmail: null, submittedAt: '' },             // avg 9
    ]);
    vi.mocked(db.restaurants.listByCompetition).mockResolvedValue([
      { id: 'r1', name: 'Burger Barn', dish: '', competitionId: 'c1', location: 'Downtown', city: 'LA', description: '', image: '', active: true },
      { id: 'r2', name: 'Patty Palace', dish: '', competitionId: 'c1', location: 'Uptown', city: 'LA', description: '', image: '', active: true },
    ]);

    const res = await request.get('/api/competitions/c1/results');
    expect(res.status).toBe(200);

    const byId = Object.fromEntries(res.body.restaurants.map((r: { restaurantId: string }) => [r.restaurantId, r]));
    expect(byId.r1.avgScore).toBe(7); // (8 + 6) / 2
    expect(byId.r1.voteCount).toBe(2);
    expect(byId.r2.avgScore).toBe(9);
    // sorted descending by avgScore
    expect(res.body.restaurants[0].restaurantId).toBe('r2');
  });

  it('ignores non-numeric score values when averaging', async () => {
    vi.mocked(db.votes.getByCompetition).mockResolvedValue([
      { id: 'v1', tokenId: 't1', competitionId: 'c1', restaurantId: 'r1', scores: { flavor: 10, comment: 'great' as unknown as number }, notes: '', raffleEmail: null, submittedAt: '' },
    ]);
    vi.mocked(db.restaurants.listByCompetition).mockResolvedValue([]);

    const res = await request.get('/api/competitions/c1/results');
    expect(res.body.restaurants[0].avgScore).toBe(10);
  });

  it('serves from cache when a fresh entry exists, without touching the db', async () => {
    vi.mocked(cacheGet).mockReturnValue({ competitionId: 'c1', restaurants: [] });

    const res = await request.get('/api/competitions/c1/results');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ competitionId: 'c1', restaurants: [] });
    expect(db.votes.getByCompetition).not.toHaveBeenCalled();
    expect(cacheSet).not.toHaveBeenCalled();
  });
});
