import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Param } from '../../db/adapter';
import { E } from '../../errors';
import { parse } from '../../util/validate';
import { writeAuditQ } from '../audit/service';
import { refuseIfHqOwnsCatalogQ } from './hqOwned';

// Categories, brands, units and suppliers: small lists a manager edits and the product form picks from.
// No delete: a product may still point at one, and renaming covers the real need.

const name = z.string().trim().min(1).max(120);
const optionalText = (max: number) => z.string().trim().max(max).nullish();

type Kind = {
  path: string;
  table: 'categories' | 'brands' | 'units' | 'suppliers' | 'expense_categories' | 'service_categories';
  entity: string;
  /** How the entry is called in messages shown to people. Defaults to `entity`. */
  label?: string;
  extra: z.ZodRawShape;
  /** Column ↔ JSON field for the extra attributes. */
  columns: Record<string, string>;
};

const KINDS: Kind[] = [
  { path: '/categories', table: 'categories', entity: 'category', extra: {}, columns: {} },
  { path: '/brands', table: 'brands', entity: 'brand', extra: {}, columns: {} },
  {
    path: '/expense-categories',
    table: 'expense_categories',
    entity: 'expense_category',
    label: 'expense category',
    extra: {},
    columns: {},
  },
  {
    path: '/service-categories',
    table: 'service_categories',
    entity: 'service_category',
    label: 'service type',
    extra: {},
    columns: {},
  },
  { path: '/units', table: 'units', entity: 'unit', extra: { fractional: z.boolean() }, columns: { fractional: 'fractional' } },
  {
    path: '/suppliers',
    table: 'suppliers',
    entity: 'supplier',
    extra: { address: optionalText(300), phone: optionalText(40), email: optionalText(120) },
    columns: { address: 'address', phone: 'phone', email: 'email' },
  },
];

const duplicateMessage = (kind: Kind, name: string) => {
  const label = kind.label ?? kind.entity;
  return `There is already ${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label} called "${name}"`;
};

type Row = Record<string, unknown> & { id: number; name: string };

const toJson = (kind: Kind, r: Row) => {
  const out: Record<string, unknown> = { id: r.id, name: r.name };
  for (const [field, column] of Object.entries(kind.columns)) out[field] = field === 'fractional' ? r[column] === 1 : (r[column] ?? null);
  return out;
};

export default async function lookupRoutes(app: FastifyInstance) {
  const db = app.database;
  const read = { preHandler: app.authenticate };
  const write = { preHandler: app.requireRole('manager') };

  for (const kind of KINDS) {
    const createBody = z.object({ name, ...kind.extra });
    const patchBody = z.object({ name, ...kind.extra }).partial();
    const get = (id: number) => db.one<Row>(`SELECT * FROM ${kind.table} WHERE id = ?`, [id]);
    const taken = async (n: string, exceptId = 0) =>
      !!(await db.one(`SELECT 1 FROM ${kind.table} WHERE lower(name) = lower(?) AND id <> ? LIMIT 1`, [n, exceptId]));
    const dbValue = (field: string, v: unknown): Param => (field === 'fractional' ? (v ? 1 : 0) : ((v ?? null) as Param));

    app.get(kind.path, read, async () => {
      const rows = await db.all<Row>(`SELECT * FROM ${kind.table} ORDER BY lower(name), id`);
      return { data: rows.map((r) => toJson(kind, r)) };
    });

    // Once connected, these four lists are HQ's (docs/12 §15, P3a): a second source would fight the one that comes down.
    const hqOwned = ['categories', 'brands', 'units', 'suppliers'].includes(kind.table);
    const refuseIfConnected = async () => {
      if (hqOwned) await refuseIfHqOwnsCatalogQ(db, 'categories, brands, units and suppliers');
    };

    app.post(kind.path, write, async (req, reply) => {
      await refuseIfConnected();
      const b = parse(createBody, req.body) as Record<string, unknown> & { name: string };
      if (await taken(b.name)) throw E.conflict('DUPLICATE_NAME', duplicateMessage(kind, b.name));
      const fields = Object.keys(kind.columns);
      const id = await db.tx(async (tx) => {
        const cols = ['name', ...fields.map((f) => kind.columns[f]!)];
        const newId = (await tx.one<{ id: number }>(
          `INSERT INTO ${kind.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`,
          [b.name, ...fields.map((f) => dbValue(f, b[f]))],
        ))!.id;
        await writeAuditQ(tx, {
          userId: req.auth.id,
          action: `${kind.entity}.create`,
          entity: kind.entity,
          entityId: newId,
          after: { name: b.name },
        });
        return newId;
      });
      return reply.status(201).send(toJson(kind, (await get(id))!));
    });

    app.patch(`${kind.path}/:id`, write, async (req) => {
      await refuseIfConnected();
      const id = Number((req.params as { id: string }).id);
      const b = parse(patchBody, req.body) as Record<string, unknown>;
      const before = await get(id);
      if (!before) throw E.notFound(kind.entity);
      if (typeof b.name === 'string' && (await taken(b.name, id))) throw E.conflict('DUPLICATE_NAME', duplicateMessage(kind, b.name));

      const sets: string[] = [];
      const vals: Param[] = [];
      if (b.name !== undefined) {
        sets.push('name = ?');
        vals.push(b.name as string);
      }
      for (const [field, column] of Object.entries(kind.columns)) {
        if (b[field] === undefined) continue;
        sets.push(`${column} = ?`);
        vals.push(dbValue(field, b[field]));
      }
      if (sets.length === 0) return toJson(kind, before);
      await db.tx(async (tx) => {
        await tx.run(`UPDATE ${kind.table} SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
        await writeAuditQ(tx, {
          userId: req.auth.id,
          action: `${kind.entity}.update`,
          entity: kind.entity,
          entityId: id,
          before: toJson(kind, before),
          after: toJson(kind, (await tx.one<Row>(`SELECT * FROM ${kind.table} WHERE id = ?`, [id]))!),
        });
      });
      return toJson(kind, (await get(id))!);
    });
  }
}
