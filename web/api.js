import { isCreation } from '../api/entities.js'

function requestError(message, write, status, code) {
  const unknown = write && (!status || status < 400 || status === 408 || status >= 500)
  const error = new Error(
    unknown ? message + ' Write outcome is unknown. Check the gateway before retrying.' : message,
  )
  error.status = status
  error.code = code
  error.outcomeUnknown = unknown
  return error
}

export function gateway(id, revision) {
  return async (path, method = 'GET', body) => {
    const url = id === undefined ? '/api/nodes' : '/api/' + encodeURIComponent(id) + '/' + path
    const write = method !== 'GET'
    const payload = JSON.stringify(body)
    const controller = new AbortController()
    let res, data, timer
    // A write may need two 12-second upstream calls, including the read-only check.
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(
        () => {
          controller.abort()
          reject(controller.signal.reason)
        },
        write ? 30000 : 15000,
      )
    })
    async function request() {
      res = await fetch(url, {
        method,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'x-konga-request': '1',
          ...(revision ? { 'x-konga-revision': revision } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: payload,
      })
      if (res.status === 204) return null
      const text = await res.text()
      if (!text && (method === 'DELETE' || method === 'PUT')) return null
      return JSON.parse(text)
    }
    try {
      data = await Promise.race([request(), deadline])
    } catch {
      const message = controller.signal.aborted
        ? 'Request timed out.'
        : res
          ? 'Invalid response from the console.'
          : 'Cannot reach the console.'
      throw requestError(message, write, res?.status)
    } finally {
      clearTimeout(timer)
    }
    if (!res.ok)
      throw requestError(
        (data?.message || 'Request failed') + (data?.fields ? ' ' + JSON.stringify(data.fields) : ''),
        write,
        res.status,
        data?.code,
      )
    if (method === 'POST' && !isCreation(res.status, data, body?.id))
      throw requestError('Invalid creation response.', write, res.status, data?.code)
    return data
  }
}
