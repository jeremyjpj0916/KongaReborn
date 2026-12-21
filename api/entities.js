// Admin API collections and their schema names are not always identical.
export const collections = {
  services: 'services',
  routes: 'routes',
  plugins: 'plugins',
  consumers: 'consumers',
  upstreams: 'upstreams',
  certificates: 'certificates',
  snis: 'snis',
  ca_certificates: 'ca_certificates',
  vaults: 'vaults',
  keys: 'keys',
  'key-sets': 'key_sets',
}
export const credentials = {
  'key-auth': 'keyauth_credentials',
  'basic-auth': 'basicauth_credentials',
  'hmac-auth': 'hmacauth_credentials',
  jwt: 'jwt_secrets',
  oauth2: 'oauth2_credentials',
  acls: 'acls',
  'mtls-auth': 'mtls_auth_credentials',
}
export const schemas = { ...collections, ...credentials, targets: 'targets' }
export const identity = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export const pluginName = /^[a-z0-9][a-z0-9._-]{0,127}$/i

// Both the console and the browser must be able to confirm which entity was created.
export function isCreation(status, data, requestedId) {
  return (
    status === 201 &&
    data !== null &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    !['message', 'error', 'errors', 'fields', 'code'].some((key) => Object.hasOwn(data, key)) &&
    typeof data.id === 'string' &&
    identity.test(data.id) &&
    (requestedId === undefined ||
      (typeof requestedId === 'string' && requestedId.toLowerCase() === data.id.toLowerCase()))
  )
}
