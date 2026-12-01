import { parse } from '@pos/core/validate';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addAddress, changePassword, hashPassword, listAddresses, logIn, logOut, MIN_PASSWORD, removeAddress, signUp } from './service';

const SIGNUP_LIMIT = { max: 10, timeWindow: '1 hour' };
const LOGIN_LIMIT = { max: 20, timeWindow: '1 minute' };

const solution = z.object({
  id: z.string().max(40),
  expires: z.number(),
  bits: z.number(),
  signature: z.string().max(128),
  counter: z.number(),
});
const name = z.string().trim().min(2).max(80);
const phone = z.string().trim().min(5).max(40);

/**
 * Accounts and addresses (docs/22 §5). Sign-up and sign-in are two of the shop's open doors: each is rate limited per address, takes a small body, and
 * answers a wrong phone and a wrong password with the same words. Everything else here asks for a customer's sign-in.
 */
export default async function customerRoutes(app: FastifyInstance) {
  const db = app.database;
  const mine = { preHandler: app.customerOnly };

  app.post('/auth/signup', { config: { rateLimit: SIGNUP_LIMIT }, bodyLimit: 4096 }, async (req, reply) => {
    const b = parse(
      z.object({
        name,
        phone,
        password: z.string().min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters`).max(200),
        challenge: solution.optional(),
      }),
      req.body,
    );
    app.pow.verify(b.challenge); // one hash: a robot making accounts by the thousand pays for each
    const passwordHash = await hashPassword(b.password); // slow: before the transaction
    const done = await db.tx((tx) => signUp(tx, { name: b.name, phone: b.phone, passwordHash }));
    return reply.status(201).send(done);
  });

  // The puzzle for a sign-up (docs/22 §11): nothing about the customer is asked or sent anywhere.
  app.get('/auth/challenge', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async () => ({
    enabled: app.pow.enabled,
    challenge: app.pow.enabled ? app.pow.issue() : null,
  }));

  app.post('/auth/login', { config: { rateLimit: LOGIN_LIMIT }, bodyLimit: 4096 }, async (req) => {
    const b = parse(z.object({ phone, password: z.string().min(1).max(200) }), req.body);
    return logIn(db, b.phone, b.password);
  });

  app.post('/auth/logout', mine, async (req, reply) => {
    await logOut(db, req.sessionToken);
    return reply.status(204).send();
  });

  // A customer changes their own password: the current one is needed, every other sign-in is ended, and a lock from wrong tries is lifted.
  app.post('/me/password', { ...mine, config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: 4096 }, async (req, reply) => {
    const b = parse(
      z.object({
        current: z.string().min(1).max(200),
        password: z.string().min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters`).max(200),
      }),
      req.body,
    );
    await changePassword(db, req.customer.id, req.sessionToken, b.current, b.password);
    return reply.status(204).send();
  });

  app.get('/me', mine, async (req) => ({ customer: req.customer }));

  app.get('/me/addresses', mine, async (req) => ({ data: await listAddresses(db, req.customer.id) }));
  app.post('/me/addresses', { ...mine, bodyLimit: 4096 }, async (req, reply) => {
    const b = parse(
      z.object({
        label: z.string().trim().min(1).max(40),
        zoneId: z.number().int().min(1).optional(),
        text: z.string().trim().min(3).max(300),
      }),
      req.body,
    );
    return reply.status(201).send(await db.tx((tx) => addAddress(tx, req.customer.id, b)));
  });
  app.delete('/me/addresses/:id', mine, async (req, reply) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().min(1) }), req.params);
    await db.tx((tx) => removeAddress(tx, req.customer.id, id));
    return reply.status(204).send();
  });
}
