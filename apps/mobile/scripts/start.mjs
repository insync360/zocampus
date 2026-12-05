// `npm run mobile:start`: Expo dev server pointed at STAGING unless APP_VARIANT is set on purpose.
// (Inline VAR=value does not work in Windows cmd, so the variable is set here.)
import { spawnSync } from 'node:child_process'

const env = { ...process.env, APP_VARIANT: process.env.APP_VARIANT || 'staging' }
const result = spawnSync('npx', ['expo', 'start', ...process.argv.slice(2)], { stdio: 'inherit', env, shell: true })
process.exit(result.status ?? 1)
