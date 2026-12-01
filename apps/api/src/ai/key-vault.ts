import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/*
  Encrypts companies' own API keys (AES-256-GCM). The secret comes from the
  server's environment (AI_KEYS_SECRET), so a copy of the database alone opens
  nothing.

  - Every key is bound to its company and provider ("additional data"): an
    encrypted key copied to another company's row can't be opened there.
  - GCM also detects changes: a key that was tampered with fails to open.
  - Changing the secret: put the old one in AI_KEYS_SECRET_PREVIOUS. Each stored
    key says which secret it needs, so old keys keep working; new ones use the
    new secret.

  Stored as "v1.<secret id>.<iv>.<tag>.<encrypted>", base64url parts. The
  secret id is the start of a hash of the secret and reveals nothing about it.
*/

const VERSION = 'v1'
const IV_BYTES = 12
const TAG_BYTES = 16

export type KeyOwner = { companyId: string; provider: string }

export type KeyVault = {
  encrypt(apiKey: string, owner: KeyOwner): string
  /** null: it can't be opened (another secret, or not what was stored) */
  decrypt(stored: string, owner: KeyOwner): string | null
}

/** 32 random bytes as base64, e.g. from: node -e "console.log(crypto.randomBytes(32).toString('base64'))" */
export function parseVaultSecret(text: string): Buffer | null {
  const trimmed = text.trim()
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(trimmed)) return null
  const bytes = Buffer.from(trimmed, 'base64')
  return bytes.length === 32 ? bytes : null
}

const secretId = (secret: Buffer) =>
  createHash('sha256').update('hub:ai-key-vault:').update(secret).digest('base64url').slice(0, 8)

const additionalData = ({ companyId, provider }: KeyOwner) => Buffer.from(`hub:ai-key:${companyId}:${provider}`)

export function createKeyVault(current: Buffer, previous: Buffer[] = []): KeyVault {
  const secrets = new Map([current, ...previous].map((secret) => [secretId(secret), secret]))
  const currentId = secretId(current)

  return {
    encrypt(apiKey, owner) {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', current, iv, { authTagLength: TAG_BYTES })
      cipher.setAAD(additionalData(owner))
      const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()])
      const parts = [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url'))
      return [VERSION, currentId, ...parts].join('.')
    },

    decrypt(stored, owner) {
      const [version, id, ...parts] = stored.split('.')
      const secret = secrets.get(id ?? '')
      if (version !== VERSION || !secret || parts.length !== 3) return null
      const [iv, tag, encrypted] = parts.map((part) => Buffer.from(part, 'base64url'))
      // A shortened tag would be much easier to forge
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null
      try {
        const decipher = createDecipheriv('aes-256-gcm', secret, iv, { authTagLength: TAG_BYTES })
        decipher.setAAD(additionalData(owner))
        decipher.setAuthTag(tag)
        return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
      } catch {
        return null
      }
    },
  }
}
