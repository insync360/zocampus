// Serves the built app (dist/) on Heroku. The UI is a single-page app with mock data:
// there is no backend, so this only hands out static files.
import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist')
const app = express()

// Asset filenames carry a content hash, so they can be cached hard; index.html must not be.
app.use(
  express.static(dist, {
    index: false,
    maxAge: '1y',
    setHeaders: (res, file) => {
      if (file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache')
    },
  }),
)

// Every other path renders index.html, so react-router handles the route.
app.use((_req, res) => res.sendFile(path.join(dist, 'index.html')))

const port = process.env.PORT || 3000
app.listen(port, () => console.log(`School OS listening on ${port}`))
