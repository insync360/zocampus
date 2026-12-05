const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const projectRoot = __dirname
const repoRoot = path.resolve(projectRoot, '../..')
const config = getDefaultConfig(projectRoot)

// shared/ is plain TypeScript outside any package, so watch it
// explicitly, plus the hoisted root node_modules (not the whole repo, which holds the web app and server). "@shared/*" itself resolves through tsconfig paths (Metro reads them natively).
config.watchFolders = [
  ...new Set([...(config.watchFolders ?? []), path.join(repoRoot, 'shared'), path.join(repoRoot, 'node_modules')]),
]
config.resolver.nodeModulesPaths = [path.join(projectRoot, 'node_modules'), path.join(repoRoot, 'node_modules')]

module.exports = config
