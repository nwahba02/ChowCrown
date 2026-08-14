import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import supertest from 'supertest';
import adminRoutes from '../routes/admin.js';

vi.mock('../db.js', () => ({
  db: {
    competitions: { create: vi.fn(), listAll: vi.fn(), update: vi.fn(), findById: vi.fn() },
    restaurants:  { create: vi.fn(), listAll: vi.fn(), update: vi.fn(), remove: vi.fn() },
    tokens:       { existsForRestaurant: vi.fn() },
    votes:        { getAll: vi.fn(), getByCompetition: vi.fn() },
    contacts:     { list: vi.fn() },
  },
}));

import { db } from '../db.js';

const app = express();
app.use(express.json());
app.use('/api/admin', adminRoutes);

const request = supertest(app);

const ADMIN_KEY = 'test-admin-key';

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ADMIN_KEY = ADMIN_KEY;
});

afterEach(() => {
  delete process.env.ADMIN_KEY;
  delete process.env.NODE_ENV;
});

const COMPETITION = {
  id: 'c1', title: 'Best Burger', category: 'Burgers', city: 'LA',
  quarter: 'Q1 2026', description: '', image: '', active: true, createdAt: '',
};

describe('admin auth gate', () => {
  it('rejects requests with no x-admin-key when ADMIN_KEY is set', async () => {
    const res = await request.get('/api/admin/competitions');
    expect(res.status).toBe(401);
  });

  it('rejects requests with the wrong x-admin-key', async () => {
    const res = await request.get('/api/admin/competitions').set('x-admin-key', 'wrong');
    expect(res.status).toBe(401);
  });

  it('allows requests with the correct x-admin-key', async () => {
    vi.mocked(db.competitions.listAll).mockResolvedValue([COMPETITION]);
    const res = await request.get('/api/admin/competitions').set('x-admin-key', ADMIN_KEY);
    expect(res.status).toBe(200);
  });
});

describe('POST /api/admin/competitions', () => {
  it('returns 400 when a required field is missing', async () => {
    const res = await request
      .post('/api/admin/competitions')
      .set('x-admin-key', ADMIN_KEY)
      .send({ title: 'Best Burger', category: 'Burgers', city: 'LA' }); // missing quarter, description
    expect(res.status).toBe(400);
  });

  it('rejects non-string fields (NoSQL-injection-shaped payloads)', async () => {
    const res = await request
      .post('/api/admin/competitions')
      .set('x-admin-key', ADMIN_KEY)
      .send({ title: { $ne: null }, category: 'Burgers', city: 'LA', quarter: 'Q1', description: 'd' });
    expect(res.status).toBe(400);
    expect(db.competitions.create).not.toHaveBeenCalled();
  });

  it('creates a competition with valid fields', async () => {
    vi.mocked(db.competitions.create).mockResolvedValue(COMPETITION);
    const res = await request
      .post('/api/admin/competitions')
      .set('x-admin-key', ADMIN_KEY)
      .send({ title: 'Best Burger', category: 'Burgers', city: 'LA', quarter: 'Q1 2026', description: 'desc' });
    expect(res.status).toBe(201);
    expect(res.body.competition).toMatchObject({ id: 'c1' });
  });
});

describe('POST /api/admin/restaurants', () => {
  it('returns 404 when the parent competition does not exist', async () => {
    vi.mocked(db.competitions.findById).mockResolvedValue(null);
    const res = await request
      .post('/api/admin/restaurants')
      .set('x-admin-key', ADMIN_KEY)
      .send({ name: 'Burger Barn', competitionId: 'missing', location: 'Downtown' });
    expect(res.status).toBe(404);
  });

  it('creates a restaurant when the competition exists', async () => {
    vi.mocked(db.competitions.findById).mockResolvedValue(COMPETITION);
    vi.mocked(db.restaurants.create).mockResolvedValue({
      id: 'r1', name: 'Burger Barn', dish: '', competitionId: 'c1',
      location: 'Downtown', city: '', description: '', image: '', active: true,
    });

    const res = await request
      .post('/api/admin/restaurants')
      .set('x-admin-key', ADMIN_KEY)
      .send({ name: 'Burger Barn', competitionId: 'c1', location: 'Downtown' });
    expect(res.status).toBe(201);
    expect(res.body.restaurant).toMatchObject({ id: 'r1' });
  });
});

describe('PATCH /api/admin/restaurants/:id', () => {
  it('returns 404 when the restaurant does not exist', async () => {
    vi.mocked(db.restaurants.update).mockResolvedValue(null);
    const res = await request
      .patch('/api/admin/restaurants/missing')
      .set('x-admin-key', ADMIN_KEY)
      .send({ name: 'New Name' });
    expect(res.status).toBe(404);
  });

  it('only forwards fields present in the body', async () => {
    vi.mocked(db.restaurants.update).mockResolvedValue({
      id: 'r1', name: 'New Name', dish: '', competitionId: 'c1',
      location: 'Downtown', city: '', description: '', image: '', active: true,
    });

    await request
      .patch('/api/admin/restaurants/r1')
      .set('x-admin-key', ADMIN_KEY)
      .send({ name: 'New Name' });

    expect(db.restaurants.update).toHaveBeenCalledWith('r1', { name: 'New Name' });
  });
});

describe('DELETE /api/admin/restaurants/:id', () => {
  it('returns 409 and does not delete when QR tokens already exist for the restaurant', async () => {
    vi.mocked(db.tokens.existsForRestaurant).mockResolvedValue(true);
    const res = await request.delete('/api/admin/restaurants/r1').set('x-admin-key', ADMIN_KEY);
    expect(res.status).toBe(409);
    expect(db.restaurants.remove).not.toHaveBeenCalled();
  });

  it('returns 404 when nothing was deleted', async () => {
    vi.mocked(db.tokens.existsForRestaurant).mockResolvedValue(false);
    vi.mocked(db.restaurants.remove).mockResolvedValue(false);
    const res = await request.delete('/api/admin/restaurants/missing').set('x-admin-key', ADMIN_KEY);
    expect(res.status).toBe(404);
  });

  it('returns ok: true on successful delete when no tokens exist', async () => {
    vi.mocked(db.tokens.existsForRestaurant).mockResolvedValue(false);
    vi.mocked(db.restaurants.remove).mockResolvedValue(true);
    const res = await request.delete('/api/admin/restaurants/r1').set('x-admin-key', ADMIN_KEY);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe('GET /api/admin/votes', () => {
  it('filters by competitionId only when it is a plain string query param', async () => {
    vi.mocked(db.votes.getByCompetition).mockResolvedValue([]);
    await request.get('/api/admin/votes?competitionId=c1').set('x-admin-key', ADMIN_KEY);
    expect(db.votes.getByCompetition).toHaveBeenCalledWith('c1');
  });

  it('falls back to getAll when competitionId is an injected object via query string', async () => {
    vi.mocked(db.votes.getAll).mockResolvedValue([]);
    await request.get('/api/admin/votes?competitionId[$ne]=').set('x-admin-key', ADMIN_KEY);
    expect(db.votes.getAll).toHaveBeenCalled();
    expect(db.votes.getByCompetition).not.toHaveBeenCalled();
  });
});
