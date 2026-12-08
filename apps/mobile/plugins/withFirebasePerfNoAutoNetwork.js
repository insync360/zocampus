// Switches off Firebase Performance's automatic network instrumentation (the Gradle plugin's bytecode rewrite of
// OkHttp, which React Native's fetch uses). Those traces would carry each request's full path, ids included; the app
// sends its own traces by route pattern instead (src/reporting.ts traceFetch). Android only: on iOS the same switch
// is a runtime setting.
const { withGradleProperties } = require('expo/config-plugins')

const KEY = 'firebasePerformanceInstrumentationEnabled'

module.exports = function withFirebasePerfNoAutoNetwork(config) {
  return withGradleProperties(config, (cfg) => {
    cfg.modResults = cfg.modResults.filter((item) => !(item.type === 'property' && item.key === KEY))
    cfg.modResults.push({ type: 'property', key: KEY, value: 'false' })
    return cfg
  })
}
