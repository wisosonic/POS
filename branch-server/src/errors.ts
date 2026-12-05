import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, errorHandler as coreErrorHandler } from '@pos/core/errors';
import { isConstraintViolation, isUniqueViolation } from '@pos/core/adapter';

export * from '@pos/core/errors';

/** A foreign-key failure on PostgreSQL (23503) or MySQL (ER_NO_REFERENCED_ROW_2 / ER_ROW_IS_REFERENCED_2). */
function isForeignKeyViolation(err: unknown): boolean {
  const code = String((err as { code?: unknown } | null)?.code ?? '');
  return code === '23503' || code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW' || code === 'ER_ROW_IS_REFERENCED_2';
}

/**
 * The server's error handler. The core one translates SQLite's constraint errors into the API's problem codes; the same rules fired by
 * PostgreSQL or MySQL arrive with other codes, so they are turned into the same answers here (the SQLite path is untouched).
 */
export function errorHandler(err: FastifyError | AppError | Error, req: FastifyRequest, reply: FastifyReply) {
  const code = String((err as { code?: unknown }).code ?? '');
  const other = !(err instanceof AppError) && !code.startsWith('SQLITE_') && isConstraintViolation(err);
  if (other) {
    const message = String((err as { message?: unknown }).message ?? '');
    if (isForeignKeyViolation(err))
      return coreErrorHandler(new AppError(422, 'INVALID_REFERENCE', 'A referenced record does not exist'), req, reply);
    if (isUniqueViolation(err)) return coreErrorHandler(new AppError(409, 'CONFLICT', 'That record already exists'), req, reply);
    if (/REGISTER_CLOSED/.test(message))
      return coreErrorHandler(new AppError(409, 'REGISTER_CLOSED', 'The register is closed'), req, reply);
    if (/DUPLICATE_BARCODE/.test(message))
      return coreErrorHandler(new AppError(409, 'DUPLICATE_BARCODE', 'Another active product already has this barcode'), req, reply);
    req.log.warn({ err }, 'database constraint violation');
    return coreErrorHandler(new AppError(400, 'VALIDATION', 'The data violates a rule'), req, reply);
  }
  return coreErrorHandler(err as FastifyError, req, reply);
}
