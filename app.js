#!/usr/bin/env node
import { buildServer } from './api/server.js'
const app = buildServer()
const address = await app.listen({
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 1337),
})
console.log('Konga Reborn listening at ' + address)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close())
