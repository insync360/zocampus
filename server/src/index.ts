// School OS API server entry point. For now it only reports that it started; the Hono app arrives in Prompt 3.
const env = process.env.NODE_ENV ?? 'development'
const port = Number(process.env.PORT ?? 3000)

console.log(`School OS server starting (env: ${env}, port: ${port})`)
