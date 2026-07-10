import http from 'node:http'
import type { EventMapper } from './events'
import type { HookEnvelope, HubState } from './types'

const MAX_BODY = 256 * 1024

export interface AnswerRequest {
  cardId: string
  optionKey: string
  typedText?: string
}

/**
 * The event intake: hooks (local, and remote via ssh -R tunnel) POST here.
 * Binds to 127.0.0.1 only; a bearer token guards against other users on a
 * shared remote box reaching the tunneled port.
 */
export function startServer(opts: {
  port: number
  token: string
  mapper: EventMapper
  screenshot?: () => Promise<Buffer | null>
  getState?: () => HubState
  answer?: (req: AnswerRequest) => Promise<{ ok: boolean; error?: string }>
  onError?: (err: Error) => void
}): http.Server {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? ''
    if (auth !== `Bearer ${opts.token}`) {
      res.writeHead(401).end('unauthorized')
      return
    }

    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, app: 'clinder' }))
      return
    }

    if (req.method === 'GET' && req.url === '/screenshot' && opts.screenshot) {
      opts.screenshot().then(
        (png) => {
          if (!png) return res.writeHead(503).end('panel not ready')
          res.writeHead(200, { 'content-type': 'image/png' }).end(png)
        },
        () => res.writeHead(500).end('capture failed')
      )
      return
    }

    if (req.method === 'GET' && req.url === '/state' && opts.getState) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(opts.getState()))
      return
    }

    if (req.method === 'POST' && (req.url === '/events' || req.url === '/answer')) {
      const url = req.url
      let body = ''
      let overflow = false
      req.on('data', (chunk) => {
        body += chunk
        if (body.length > MAX_BODY) {
          overflow = true
          req.destroy()
        }
      })
      req.on('end', () => {
        if (overflow) return
        try {
          const parsed = JSON.parse(body)
          if (url === '/events') {
            opts.mapper.handle(parsed as HookEnvelope)
            res.writeHead(200).end('ok')
          } else if (opts.answer) {
            opts.answer(parsed as AnswerRequest).then((result) => {
              res.writeHead(result.ok ? 200 : 422, { 'content-type': 'application/json' })
              res.end(JSON.stringify(result))
            })
          } else {
            res.writeHead(404).end('not found')
          }
        } catch (err) {
          console.error('[server] bad request:', err)
          res.writeHead(400).end('bad request')
        }
      })
      return
    }

    res.writeHead(404).end('not found')
  })

  server.on('error', (err) => {
    console.error('[server]', err)
    opts.onError?.(err as Error)
  })

  server.listen(opts.port, '127.0.0.1', () => {
    console.log(`[server] clinder hub listening on 127.0.0.1:${opts.port}`)
  })
  return server
}
