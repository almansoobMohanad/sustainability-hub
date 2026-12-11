/*
  All database tables are defined in this folder and re-exported from here,
  so drizzle-kit (migrations) and the query client see the same schema.
  One file per area; re-export each one below.
*/

// Users, sessions, accounts, verification tokens, rate limits, companies (Better Auth)
export * from './auth'
// Emission factor library, company settings and the sources each company tracks
export * from './factors'
// Emission entries, their audit trail and spreadsheet imports
export * from './emissions'
// Reports (SEDG, ESG Ready, IFRS S1 and S2) and their edit history
export * from './reports'
// AI drafting: connections, companies' own keys (encrypted), allowances and usage
export * from './ai'
// The written emissions summary (dashboard) and its history
export * from './summaries'
// COSIRI assessments (certifications), their documents (files in file storage) and history
export * from './certifications'
// Reduction targets, the business metrics of intensity targets, and their history
export * from './targets'
// Reduction initiatives: who does what to reach the targets, and their history
export * from './initiatives'
