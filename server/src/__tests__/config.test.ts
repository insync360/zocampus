import { describe, expect, it } from 'vitest'
import { DEV_AUTH_SECRET } from '../auth/config'
import { ConfigError, DEV_IP_HASH_SECRET, loadConfig } from '../config'

const base = { DATABASE_URL: 'postgres://u:secret-password@localhost:5432/db' }

describe('loadConfig', () => {
  it('applies the defaults', () => {
    const config = loadConfig(base)
    expect(config).toEqual({
      nodeEnv: 'development',
      port: 3000,
      database: { kind: 'url', url: base.DATABASE_URL },
      platformDatabase: undefined,
      logLevel: 'info',
      releaseSha: 'dev',
      sentryDsn: undefined,
      appOrigins: [],
      appMinVersionCode: 1,
      trustedProxyHops: 0,
      ipHashSecret: DEV_IP_HASH_SECRET,
      auth: {
        secret: DEV_AUTH_SECRET,
        previousSecrets: [],
        schoolBaseDomain: undefined,
        schoolResolution: 'subdomain',
        defaultSchool: undefined,
        appBaseUrl: undefined,
        trustForwardedHost: false,
        secureCookies: false,
        devSchoolOverride: true,
        logCodes: true,
      },
      push: { delivery: 'log', vapid: undefined, fcm: undefined, variant: 'staging' },
      messaging: { sms: undefined, whatsapp: undefined, email: undefined, outboundAllowlist: undefined },
      payments: { simulated: true, razorpay: false, forceTest: false },
      files: { kind: 'local', dir: undefined },
      warnings: [],
    })
  })

  it('reads every variable', () => {
    const config = loadConfig({
      ...base,
      NODE_ENV: 'test',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      RELEASE_SHA: 'a'.repeat(40),
      SENTRY_DSN: 'https://abc@o1.ingest.sentry.io/2',
      APP_ORIGINS: 'https://demo.schoolos.in, http://localhost:5173',
      TRUSTED_PROXY_HOPS: '2',
      IP_HASH_SECRET: 's'.repeat(40),
      PLATFORM_DATABASE_URL: 'postgres://platform_app@db.internal:5432/school_os',
    })
    expect(config).toMatchObject({
      platformDatabase: { kind: 'url', url: 'postgres://platform_app@db.internal:5432/school_os' },
      nodeEnv: 'test',
      port: 8080,
      logLevel: 'warn',
      releaseSha: 'a'.repeat(40),
      sentryDsn: 'https://abc@o1.ingest.sentry.io/2',
      appOrigins: ['https://demo.schoolos.in', 'http://localhost:5173'],
      trustedProxyHops: 2,
      ipHashSecret: 's'.repeat(40),
    })
  })

  it('treats empty strings as unset, so an empty SENTRY_DSN= line disables Sentry', () => {
    const config = loadConfig({ ...base, SENTRY_DSN: '', RELEASE_SHA: '', APP_ORIGINS: '' })
    expect(config.sentryDsn).toBeUndefined()
    expect(config.releaseSha).toBe('dev')
    expect(config.appOrigins).toEqual([])
  })

  it('fails fast with every problem listed and no values echoed', () => {
    let error: unknown
    try {
      loadConfig({
        DATABASE_URL: 'mysql://u:secret-password@h/db',
        PORT: 'eighty',
        NODE_ENV: 'staging',
        APP_ORIGINS: 'https://ok.example, not a url, https://x.example/path',
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ConfigError)
    const message = (error as Error).message
    expect(message).toMatch(/^Invalid configuration/)
    expect(message).toContain('DATABASE_URL')
    expect(message).toContain('PORT')
    expect(message).toContain('NODE_ENV')
    expect(message).toContain('APP_ORIGINS')
    expect(message).not.toContain('secret-password')
  })

  it('rejects a PLATFORM_DATABASE_URL that is not a postgres URL', () => {
    expect(() => loadConfig({ ...base, PLATFORM_DATABASE_URL: 'mysql://x@h/db' })).toThrow(/PLATFORM_DATABASE_URL/)
  })

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/)
  })

  it('rejects an out-of-range port and an unknown log level', () => {
    expect(() => loadConfig({ ...base, PORT: '70000' })).toThrow(/PORT/)
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/)
  })
})

describe('loadConfig with DB_AUTH=iam (AWS)', () => {
  const iam = {
    DB_AUTH: 'iam',
    DB_HOST: 'school-os-staging.cd2owigs0eeh.ap-south-1.rds.amazonaws.com',
    DB_NAME: 'school_os',
    DB_USER: 'app_user',
    DB_SSL_CA: '/opt/school-os/current/certs/rds-global-bundle.pem',
    AWS_REGION: 'ap-south-1',
  }

  it('builds IAM settings for app_user (no password anywhere)', () => {
    const config = loadConfig(iam)
    expect(config.database).toEqual({
      kind: 'iam',
      host: iam.DB_HOST,
      port: 5432,
      database: 'school_os',
      user: 'app_user',
      caPath: iam.DB_SSL_CA,
      region: 'ap-south-1',
    })
    expect(config.platformDatabase).toBeUndefined()
  })

  it('adds platform_app on the same host when DB_PLATFORM_USER is set', () => {
    const config = loadConfig({ ...iam, DB_PLATFORM_USER: 'platform_app', DB_PORT: '6543' })
    expect(config.platformDatabase).toMatchObject({ kind: 'iam', user: 'platform_app', port: 6543 })
    expect(config.database).toMatchObject({ user: 'app_user', port: 6543 })
  })

  it('names every missing setting', () => {
    let message = ''
    try {
      loadConfig({ DB_AUTH: 'iam' })
    } catch (error) {
      message = (error as Error).message
    }
    for (const name of ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_SSL_CA', 'AWS_REGION']) {
      expect(message).toContain(`${name}: is required with DB_AUTH=iam`)
    }
    expect(message).not.toContain('DATABASE_URL')
  })

  it('ignores a leftover DATABASE_URL with a warning (kept in Parameter Store for one release cycle)', () => {
    const config = loadConfig({
      ...iam,
      DATABASE_URL: 'postgres://app_user@h/db?sslmode=require',
      PLATFORM_DATABASE_URL: 'postgres://platform_app@h/db',
    })
    expect(config.database).toMatchObject({ kind: 'iam', user: 'app_user' })
    expect(config.platformDatabase).toBeUndefined()
    expect(config.warnings).toEqual([
      'DATABASE_URL is ignored with DB_AUTH=iam (the server signs in with IAM tokens; see DB_USER)',
      'PLATFORM_DATABASE_URL is ignored with DB_AUTH=iam (the server signs in with IAM tokens; see DB_USER)',
    ])
    expect(loadConfig(iam).warnings).toEqual([])
  })

  it('refuses an IP address as the host', () => {
    expect(() => loadConfig({ ...iam, DB_HOST: '10.20.1.5' })).toThrow(/DB_HOST: must be a host name/)
  })

  it('never signs the API in as migrator', () => {
    expect(() => loadConfig({ ...iam, DB_USER: 'migrator' })).toThrow(/DB_USER: must not be the migration role/)
    expect(() => loadConfig({ ...iam, DB_PLATFORM_USER: 'migrator' })).toThrow(/DB_PLATFORM_USER/)
  })

  it('rejects an unknown DB_AUTH, and DB_PLATFORM_USER without iam', () => {
    expect(() => loadConfig({ ...base, DB_AUTH: 'kerberos' })).toThrow(/DB_AUTH/)
    expect(() => loadConfig({ ...base, DB_PLATFORM_USER: 'platform_app' })).toThrow(/DB_PLATFORM_USER/)
  })

  it('is accepted in production', () => {
    expect(
      loadConfig({
        ...iam,
        NODE_ENV: 'production',
        TRUSTED_PROXY_HOPS: '2',
        IP_HASH_SECRET: 'p'.repeat(32),
        // Sign-in (Prompt 5) has its own production requirements.
        APP_ENV: 'production',
        AUTH_SECRET: 'q'.repeat(32),
        SCHOOL_BASE_DOMAIN: 'schoolos.in',
        TRUST_FORWARDED_HOST: 'true',
      }).database,
    ).toMatchObject({ kind: 'iam' })
  })
})

describe('loadConfig in production', () => {
  const prod = {
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXY_HOPS: '2',
    IP_HASH_SECRET: 'p'.repeat(32),
    AUTH_SECRET: 'q'.repeat(32),
    SCHOOL_BASE_DOMAIN: 'schoolos.in',
    TRUST_FORWARDED_HOST: 'true',
    APP_ENV: 'production',
  }

  it('accepts a complete production configuration', () => {
    expect(loadConfig(prod)).toMatchObject({ nodeEnv: 'production', trustedProxyHops: 2, ipHashSecret: 'p'.repeat(32) })
  })

  it('refuses to start without TRUSTED_PROXY_HOPS', () => {
    expect(() => loadConfig({ ...prod, TRUSTED_PROXY_HOPS: undefined })).toThrow(
      /TRUSTED_PROXY_HOPS: is required in production/,
    )
    expect(() => loadConfig({ ...prod, TRUSTED_PROXY_HOPS: '' })).toThrow(/TRUSTED_PROXY_HOPS/)
    // 0 is an explicit choice and allowed.
    expect(loadConfig({ ...prod, TRUSTED_PROXY_HOPS: '0' }).trustedProxyHops).toBe(0)
  })

  it('requires an IP_HASH_SECRET of at least 32 bytes', () => {
    expect(() => loadConfig({ ...prod, IP_HASH_SECRET: undefined })).toThrow(
      /IP_HASH_SECRET: is required in production/,
    )
    expect(() => loadConfig({ ...prod, IP_HASH_SECRET: 'short' })).toThrow(/IP_HASH_SECRET: must be at least 32 bytes/)
  })

  it('rejects the development key in production', () => {
    expect(() => loadConfig({ ...prod, IP_HASH_SECRET: DEV_IP_HASH_SECRET })).toThrow(
      /IP_HASH_SECRET: must not be the development key/,
    )
  })

  it('uses S3 for documents only with an explicit FILE_STORE=s3 (a bucket name alone leaves them off)', () => {
    expect(loadConfig({ ...prod, FILES_BUCKET: 'docs-bucket', AWS_REGION: 'ap-south-1' }).files).toEqual({
      kind: 'none',
    })
    expect(
      loadConfig({ ...prod, FILE_STORE: 's3', FILES_BUCKET: 'docs-bucket', AWS_REGION: 'ap-south-1' }).files,
    ).toEqual({
      kind: 's3',
      bucket: 'docs-bucket',
      region: 'ap-south-1',
    })
  })

  it('allows only https origins for CORS', () => {
    expect(() => loadConfig({ ...prod, APP_ORIGINS: 'https://a.example,http://b.example' })).toThrow(
      /APP_ORIGINS: must be https in production/,
    )
    expect(loadConfig({ ...prod, APP_ORIGINS: 'https://a.example' }).appOrigins).toEqual(['https://a.example'])
  })

  it('accepts https://*.<domain> for the school subdomains, and refuses a broad or non-https wildcard', () => {
    const staging = 'https://staging.zocampus.in,https://*.staging.zocampus.in,https://d8zot4p44kvdn.cloudfront.net'
    expect(loadConfig({ ...prod, APP_ORIGINS: staging }).appOrigins).toEqual([
      'https://staging.zocampus.in',
      'https://*.staging.zocampus.in',
      'https://d8zot4p44kvdn.cloudfront.net',
    ])
    for (const bad of ['https://*.in', 'https://*.staging.zocampus.in:443', 'https://*', 'https://a*.zocampus.in']) {
      expect(() => loadConfig({ ...prod, APP_ORIGINS: bad }), bad).toThrow(/APP_ORIGINS/)
    }
    expect(() => loadConfig({ ...prod, APP_ORIGINS: 'http://*.staging.zocampus.in' })).toThrow(/APP_ORIGINS/)
  })

  it('requires an AUTH_SECRET of at least 32 bytes, never the development one, and uses __Host- cookies', () => {
    expect(() => loadConfig({ ...prod, AUTH_SECRET: undefined })).toThrow(/AUTH_SECRET: is required in production/)
    expect(() => loadConfig({ ...prod, AUTH_SECRET: 'short' })).toThrow(/AUTH_SECRET: must be at least 32 bytes/)
    expect(() => loadConfig({ ...prod, AUTH_SECRET: DEV_AUTH_SECRET })).toThrow(
      /AUTH_SECRET: must not be the development key/,
    )
    expect(() => loadConfig({ ...prod, AUTH_SECRET_PREVIOUS: 'tiny' })).toThrow(/AUTH_SECRET_PREVIOUS/)
    const config = loadConfig({
      ...prod,
      AUTH_SECRET_PREVIOUS: `${'r'.repeat(32)}, ${'s'.repeat(32)}`,
      SCHOOL_BASE_DOMAIN: '.SchoolOS.in',
    })
    expect(config.auth).toEqual({
      secret: 'q'.repeat(32),
      previousSecrets: ['r'.repeat(32), 's'.repeat(32)],
      schoolBaseDomain: 'schoolos.in',
      schoolResolution: 'subdomain',
      defaultSchool: undefined,
      appBaseUrl: undefined,
      trustForwardedHost: true,
      secureCookies: true,
      devSchoolOverride: false,
      // Codes stay out of production logs unless staging asks for them.
      logCodes: false,
    })
    expect(loadConfig({ ...prod, APP_ENV: 'staging', AUTH_LOG_CODES: 'true' }).auth.logCodes).toBe(true)
    expect(() => loadConfig({ ...prod, SCHOOL_BASE_DOMAIN: 'not a domain' })).toThrow(/SCHOOL_BASE_DOMAIN/)
    expect(() => loadConfig({ ...prod, SCHOOL_BASE_DOMAIN: undefined })).toThrow(/SCHOOL_BASE_DOMAIN: is required/)
    // Subdomains in production need the edge to pass the viewer's host (TRUST_FORWARDED_HOST, set with the function).
    expect(() => loadConfig({ ...prod, TRUST_FORWARDED_HOST: undefined })).toThrow(
      /TRUST_FORWARDED_HOST: is required with SCHOOL_RESOLUTION=subdomain in production/,
    )
    // Which deployment: required and spelled right.
    expect(() => loadConfig({ ...prod, APP_ENV: undefined })).toThrow(/APP_ENV: must be staging or production/)
    expect(() => loadConfig({ ...prod, APP_ENV: 'prod' })).toThrow(/APP_ENV: must be staging or production/)
    // Codes never go to production's logs, whatever AUTH_LOG_CODES says.
    expect(() => loadConfig({ ...prod, APP_ENV: 'production', AUTH_LOG_CODES: 'true' })).toThrow(
      /AUTH_LOG_CODES: must not be true in production/,
    )
    // APP_BASE_URL is https in production.
    expect(() => loadConfig({ ...prod, APP_BASE_URL: 'http://app.example' })).toThrow(
      /APP_BASE_URL: must be https in production/,
    )
    // One host, one school (staging on *.cloudfront.net): no base domain, a default school instead.
    const single = { ...prod, APP_ENV: 'staging', SCHOOL_BASE_DOMAIN: undefined, SCHOOL_RESOLUTION: 'default' }
    // ...and staging only.
    expect(() => loadConfig({ ...single, APP_ENV: 'production', DEFAULT_SCHOOL: 'aarambh' })).toThrow(
      /SCHOOL_RESOLUTION: default is for staging only/,
    )
    expect(() => loadConfig(single)).toThrow(/DEFAULT_SCHOOL: is required with SCHOOL_RESOLUTION=default/)
    expect(
      loadConfig({ ...single, DEFAULT_SCHOOL: 'aarambh', APP_BASE_URL: 'https://d8zot4p44kvdn.cloudfront.net' }).auth,
    ).toMatchObject({
      schoolResolution: 'default',
      defaultSchool: 'aarambh',
      appBaseUrl: 'https://d8zot4p44kvdn.cloudfront.net',
    })
    expect(() => loadConfig({ ...single, DEFAULT_SCHOOL: 'aarambh', APP_BASE_URL: 'https://x.example/path' })).toThrow(
      /APP_BASE_URL/,
    )
  })

  it('reads the lowest app build allowed, 1 by default', () => {
    expect(loadConfig({ ...prod, APP_MIN_VERSION_CODE: '12' }).appMinVersionCode).toBe(12)
    expect(() => loadConfig({ ...prod, APP_MIN_VERSION_CODE: '0' })).toThrow(/APP_MIN_VERSION_CODE/)
    expect(() => loadConfig({ ...prod, APP_MIN_VERSION_CODE: 'two' })).toThrow(/APP_MIN_VERSION_CODE/)
  })

  it("reads the native app's API host as a lowercase hostname, and refuses a URL", () => {
    expect(loadConfig(prod).auth.apiHost).toBeUndefined()
    expect(loadConfig({ ...prod, APP_API_HOST: 'API.ZoCampus.in' }).auth.apiHost).toBe('api.zocampus.in')
    expect(loadConfig({ ...prod, APP_API_HOST: '10.0.2.2:3000' }).auth.apiHost).toBe('10.0.2.2:3000')
    expect(() => loadConfig({ ...prod, APP_API_HOST: 'https://api.zocampus.in' })).toThrow(/APP_API_HOST/)
    expect(() => loadConfig({ ...prod, APP_API_HOST: 'api.zocampus.in/v1' })).toThrow(/APP_API_HOST/)
  })

  it('never echoes the secret in the error', () => {
    expect(() => loadConfig({ ...prod, IP_HASH_SECRET: 'tiny-secret-value' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('tiny-secret-value') }),
    )
  })
})
