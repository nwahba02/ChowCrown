import { Router, Request, Response } from 'express';
import { db } from '../db.js';
import { asyncRoute } from '../middleware.js';
import { cacheInvalidate } from '../cache.js';
import { optionalString } from '../security.js';
import { getResend } from '../email.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function sendRaffleThanksEmail(email: string, competitionTitle: string): Promise<void> {
  const resend = getResend();
  if (!resend) {
    console.warn('[votes] RESEND_API_KEY not set — raffle notification email skipped');
    return;
  }
  try {
    const { error } = await resend.emails.send({
      from: 'Chow Crown <onboarding@resend.dev>',
      to: email,
      subject: `You're entered in the ${competitionTitle} raffle!`,
      html: `
        <div style="font-family:sans-serif;font-size:14px;color:#222;max-width:480px">
          <p>Thanks for voting and entering the <strong>${competitionTitle}</strong> raffle!</p>
          <p style="color:#666;font-size:13px">Every vote you submit adds another entry — good luck!</p>
        </div>
      `,
    });
    if (error) console.error('[votes] Resend error:', JSON.stringify(error));
  } catch (err: unknown) {
    console.error('[votes] Resend threw:', err instanceof Error ? err.message : err);
  }
}

// POST /api/votes
router.post('/', asyncRoute(async (req: Request, res: Response) => {
  const { token, scores, notes = '' } = req.body as {
    token: string;
    scores: Record<string, number>;
    notes?: string;
  };
  const rawEmail = optionalString(req.body.raffleEmail, 'raffleEmail');

  if (!token || typeof token !== 'string' || !scores || typeof scores !== 'object' || Array.isArray(scores)) {
    res.status(400).json({ ok: false, error: 'token and scores are required' });
    return;
  }

  let raffleEmail: string | null = null;
  if (rawEmail !== undefined && rawEmail.trim() !== '') {
    const trimmed = rawEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(trimmed) || trimmed.length > 254) {
      res.status(400).json({ ok: false, error: 'raffleEmail must be a valid email address' });
      return;
    }
    raffleEmail = trimmed;
  }

  const scoreEntries = Object.entries(scores);
  if (scoreEntries.length === 0) {
    res.status(400).json({ ok: false, error: 'scores must have at least one criterion' });
    return;
  }
  if (!scoreEntries.every(([, v]) => typeof v === 'number' && v >= 1 && v <= 10)) {
    res.status(400).json({ ok: false, error: 'each score must be a number between 1 and 10' });
    return;
  }

  const tokenRecord = await db.tokens.findById(token);
  if (!tokenRecord) {
    res.status(404).json({ ok: false, error: 'Invalid token' });
    return;
  }
  if (!tokenRecord.redeemedAt) {
    res.status(403).json({ ok: false, error: 'Token has not been verified yet' });
    return;
  }

  const vote = await db.votes.create({
    tokenId: token,
    competitionId: tokenRecord.competitionId,
    restaurantId: tokenRecord.restaurantId,
    scores,
    notes: String(notes).slice(0, 1000),
    raffleEmail,
  });

  // null means the unique index rejected a duplicate concurrent submission.
  if (!vote) {
    res.status(409).json({ ok: false, error: 'A vote has already been submitted for this token' });
    return;
  }

  cacheInvalidate(`leaderboard:${tokenRecord.competitionId}`);
  res.json({ ok: true, voteId: vote.id });

  if (!raffleEmail) return;

  const { isNew } = await db.raffleNotifications.ensure(tokenRecord.competitionId, raffleEmail);
  if (isNew) {
    const competition = await db.competitions.findById(tokenRecord.competitionId);
    sendRaffleThanksEmail(raffleEmail, competition?.title ?? 'Chow Crown').catch(() => {});
  }
}));

export default router;
