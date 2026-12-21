export function gateway(id) {
  return async (path, method = 'GET', body) => {
    const res = await fetch(id === undefined ? '/api/nodes' : '/api/' + id + '/' + path, {
      method,
      headers: {
        'x-konga-request': '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: JSON.stringify(body),
    })
    if (res.status === 204) return null
    const data = await res.json()
    if (!res.ok)
      throw new Error(
        (data.message || 'Request failed') + (data.fields ? ' ' + JSON.stringify(data.fields) : ''),
      )
    return data
  }
}
