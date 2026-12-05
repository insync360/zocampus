// "@/" and "@shared/" come from tsconfig paths, which Metro resolves natively (Expo SDK 50+).
module.exports = function (api) {
  api.cache(true)
  return { presets: ['babel-preset-expo'] }
}
