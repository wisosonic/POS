import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from '@pos/core/errors';

// A proof-of-work check for the one door a robot would use to make accounts by the thousand (sign-up; docs/22 §11). It stands in for a CAPTCHA WITHOUT any
// outside service: nothing about the customer is sent anywhere. The shop hands out a small puzzle (a random id, an expiry and a number of leading zero bits,
// signed so it cannot be forged); the browser finds a number that makes SHA-256(`id.number`) start with that many zero bits, which costs a phone a second
// or so and costs a robot making thousands of accounts a great deal; the shop checks it in one hash. A puzzle works once and for a few minutes only.

export const POW_MINUTES = 5;
export type Challenge = { id: string; expires: number; bits: number; signature: string };
export type Solution = Challenge & { counter: number };

const sign = (secret: Buffer, c: Omit<Challenge, 'signature'>) =>
  createHmac('sha256', secret).update(`${c.id}.${c.expires}.${c.bits}`).digest('hex');

export function leadingZeroBits(hash: Buffer): number {
  let bits = 0;
  for (const byte of hash) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

export class ProofOfWork {
  private readonly secret = randomBytes(32); // a restart makes the puzzles in flight invalid: they last minutes anyway
  private readonly used = new Map<string, number>();

  /** `bits` 0 turns the check off (tests, or a shop that does not want it). */
  constructor(readonly bits: number) {}

  get enabled(): boolean {
    return this.bits > 0;
  }

  issue(now = Date.now()): Challenge {
    const base = { id: randomBytes(12).toString('hex'), expires: now + POW_MINUTES * 60_000, bits: this.bits };
    return { ...base, signature: sign(this.secret, base) };
  }

  /** Throws `CHALLENGE_FAILED` unless this is a puzzle the shop made, not expired, not used before, and really solved. */
  verify(s: Solution | undefined, now = Date.now()): void {
    if (!this.enabled) return;
    const fail = () => new AppError(422, 'CHALLENGE_FAILED', 'Please try again: the check that you are not a robot did not pass.');
    if (!s || !Number.isSafeInteger(s.counter) || s.counter < 0 || s.bits !== this.bits) throw fail();
    const expected = Buffer.from(sign(this.secret, { id: s.id, expires: s.expires, bits: s.bits }), 'hex');
    const given = Buffer.from(String(s.signature), 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw fail();
    if (s.expires < now || this.used.has(s.id)) throw fail();
    if (leadingZeroBits(createHash('sha256').update(`${s.id}.${s.counter}`).digest()) < this.bits) throw fail();
    this.used.set(s.id, s.expires);
    for (const [id, expires] of this.used) if (expires < now) this.used.delete(id); // only what can still be replayed is kept
  }
}

/** Find the number that solves a puzzle (what the browser does; the tests and the load test use it too). */
export function solve(c: Challenge): Solution {
  for (let counter = 0; ; counter++) {
    if (leadingZeroBits(createHash('sha256').update(`${c.id}.${counter}`).digest()) >= c.bits) return { ...c, counter };
  }
}
