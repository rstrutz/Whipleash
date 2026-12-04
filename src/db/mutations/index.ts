import { db as defaultDb, type WhipleashDB } from '../index';
import { setSyncKV } from '../syncKV';

export async function markUserEdited(database: WhipleashDB = defaultDb): Promise<void> {
  await setSyncKV('hasUserEdited', true, database);
}

export * from './folders';
export * from './songs';
export * from './blocks';
export * from './setlists';
export * from './bin';
export * from './wal';
