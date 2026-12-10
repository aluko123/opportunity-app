import { randomInt } from 'node:crypto';
import { QueryFailedError } from 'typeorm';

const MAX_INT4 = 2_147_483_647;

/** Random positive int4, used for the random-number primary keys. */
export function randomId(): number {
  return randomInt(1, MAX_INT4);
}

/** True for a PostgreSQL unique_violation (23505), from pg or pg-mem. */
export function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const code = (err.driverError as { code?: string } | undefined)?.code;
  return code === '23505' || /duplicate key|unique/i.test(err.message);
}
