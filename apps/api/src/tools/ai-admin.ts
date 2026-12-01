import { createDb, desc, eq, sql } from '@hub/db'
import { aiGrants, aiPlatform, organizations } from '@hub/db/schema'
import { companyMonth, platformMonth } from '../ai/usage'
import { databaseConfigProblem, databaseLabel, describeDatabase, readCaCertificate } from '../database-config'
import { env, loadedEnvFiles } from '../env'

/*
  Our AI's allowances and off switch (until there's a page for it):

    pnpm ai:admin status                     everyone's budget, and the companies with an allowance
    pnpm ai:admin grant <company id> 1       US$1 a month for this company (0 takes it away)
    pnpm ai:admin find <part of the name>    a company's id
    pnpm ai:admin limit 20                   the most our AI may cost a month, for everyone together
    pnpm ai:admin off | on                   stop or restart our AI for everyone, at once

  `pnpm ai:admin:supabase ...` does the same on Supabase, i.e. the LIVE
  database. It says which database it uses first. Companies' own keys aren't
  affected, and nothing here can read them.
*/

const MICRO = 1_000_000
/** Guards against a typo (100 instead of 1.00); raise them when needed */
const MAX_GRANT_USD = 100
const MAX_LIMIT_USD = 1_000

const USAGE = `Usage:
  status
  find <part of the company's name>
  grant <company id> <US dollars a month, 0 to ${MAX_GRANT_USD}>
  limit <US dollars a month for everyone, 0 to ${MAX_LIMIT_USD}>
  off | on`

/** Wrong use: shown without a stack trace */
class UsageError extends Error {}

function amount(text: string | undefined, max: number) {
  if (!text || !/^\d+(\.\d{1,2})?$/.test(text)) throw new UsageError(USAGE)
  const usd = Number(text)
  if (usd > max) throw new UsageError(`The most this accepts is US$${max}.`)
  return Math.round(usd * MICRO)
}

const usd = (micro: number) => `US$${(micro / MICRO).toFixed(2)}`
const [command, ...args] = process.argv.slice(2)

const target = describeDatabase(env.DATABASE_URL)
const caCertificate = readCaCertificate(env.DATABASE_CA_CERT)
const problem = databaseConfigProblem(target, { hasCaCertificate: Boolean(caCertificate) })
if (problem) {
  console.error(problem)
  process.exit(1)
}
console.log(`Database: ${databaseLabel(target)}${loadedEnvFiles.length ? `  [settings: ${loadedEnvFiles.join(' + ')}]` : ''}\n`)
const { db, pool } = createDb(env.DATABASE_URL, { caCertificate, maxConnections: 1 })

async function status() {
  const platform = await platformMonth(db)
  console.log(`Our AI is ${platform.enabled ? 'on' : 'OFF'}. This month: ${usd(platform.spent)} of ${usd(platform.monthlyLimit)} for everyone.`)
  const grants = await db
    .select({ id: organizations.id, name: organizations.name, allowance: aiGrants.monthlyAllowance })
    .from(aiGrants)
    .innerJoin(organizations, eq(organizations.id, aiGrants.organizationId))
    .where(sql`${aiGrants.monthlyAllowance} > 0`)
    .orderBy(desc(aiGrants.monthlyAllowance), organizations.name)
    .limit(100)
  console.log(grants.length === 0 ? 'No company has an allowance.' : `\nCompanies with an allowance${grants.length === 100 ? ' (the first 100)' : ''}:`)
  for (const company of grants) {
    const month = await companyMonth(db, company.id)
    console.log(`  ${company.id}  ${usd(month.hub)} of ${usd(company.allowance)}  ${company.name}`)
  }
}

async function find(words: string) {
  if (words.length < 2) throw new UsageError(USAGE)
  const found = await db
    .select({ id: organizations.id, name: organizations.name, createdAt: organizations.createdAt })
    .from(organizations)
    // strpos, not LIKE: % and _ in the text are just characters
    .where(sql`strpos(lower(${organizations.name}), lower(${words})) > 0`)
    .orderBy(organizations.name)
    .limit(20)
  if (found.length === 0) console.log('No company with this name.')
  for (const company of found) {
    console.log(`  ${company.id}  created ${company.createdAt.toISOString().slice(0, 10)}  ${company.name}`)
  }
}

async function grant(companyId: string | undefined, dollars: string | undefined) {
  // By id only: anyone can give their company any name
  if (!companyId || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(companyId)) throw new UsageError(USAGE)
  const monthlyAllowance = amount(dollars, MAX_GRANT_USD)
  const [company] = await db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, companyId))
  if (!company) throw new UsageError('There is no company with this id.')
  await db
    .insert(aiGrants)
    .values({ organizationId: companyId, monthlyAllowance })
    .onConflictDoUpdate({ target: aiGrants.organizationId, set: { monthlyAllowance, updatedAt: sql`now()` } })
  console.log(`${company.name}: ${usd(monthlyAllowance)} a month.`)
}

async function setPlatform(changes: { enabled?: boolean; monthlyLimit?: number }) {
  await db
    .insert(aiPlatform)
    .values(changes)
    .onConflictDoUpdate({ target: aiPlatform.id, set: { ...changes, updatedAt: sql`now()` } })
  const platform = await platformMonth(db)
  console.log(`Our AI is ${platform.enabled ? 'on' : 'OFF'}, at most ${usd(platform.monthlyLimit)} a month for everyone.`)
}

try {
  if (command === 'status' && args.length === 0) await status()
  else if (command === 'find') await find(args.join(' ').trim())
  else if (command === 'grant' && args.length === 2) await grant(args[0], args[1])
  else if (command === 'limit' && args.length === 1) await setPlatform({ monthlyLimit: amount(args[0], MAX_LIMIT_USD) })
  else if ((command === 'off' || command === 'on') && args.length === 0) await setPlatform({ enabled: command === 'on' })
  else throw new UsageError(USAGE)
} catch (error) {
  console.error(error instanceof UsageError ? error.message : error)
  process.exitCode = 1
} finally {
  await pool.end()
}
