export { createDb, type Database, type DatabaseOptions, type DatabasePool } from './client'
export { DEV_DATABASE_URL } from './dev-database-url'
export { loadFactorLibrary, MY_GRID_LIBRARY, UK_FACTOR_LIBRARY, type FactorLibraryResult } from './factor-library'
export { runMigrations } from './migrate'

// Drizzle's query helpers, re-exported so apps use the same drizzle-orm copy as
// this package (two copies would break its types). Add more as they're needed.
export { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lt, ne, or, sql, type SQL } from 'drizzle-orm'
// alias(): the same table twice in one query (e.g. an entry's creator and reviewer)
export { alias } from 'drizzle-orm/pg-core'
