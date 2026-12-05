import type { Queryable } from '../../db/adapter';
import { E } from '../../errors';

// Once a branch is connected, the catalog (products, categories, brands, units, suppliers) is HQ's: it comes down by itself, and a second source
// would fight it (docs/12 §17). Not connected, the branch works as before.

export const hqOwnsCatalogQ = async (q: Queryable): Promise<boolean> => !!(await q.one('SELECT 1 FROM hq_link WHERE id = 1'));

/** Throw `409 HQ_OWNS_CATALOG` while this branch is connected to HQ. */
export async function refuseIfHqOwnsCatalogQ(q: Queryable, what = 'the catalog'): Promise<void> {
  if (await hqOwnsCatalogQ(q))
    throw E.conflict('HQ_OWNS_CATALOG', `This branch is connected to HQ: ${what} is changed at HQ and arrives here by itself.`);
}
