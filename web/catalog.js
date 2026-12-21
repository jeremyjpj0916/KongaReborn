import {
  LayoutDashboard,
  Server,
  Waypoints,
  Puzzle,
  Users,
  Network,
  ScrollText,
  ShieldCheck,
  Globe,
  Vault,
  KeyRound,
  Layers,
  Camera,
} from '@lucide/vue'
export const sections = [
  [
    'Gateway',
    [
      ['overview', 'Overview', LayoutDashboard],
      ['services', 'Services', Server],
      ['routes', 'Routes', Waypoints],
      ['plugins', 'Plugins', Puzzle],
      ['consumers', 'Consumers', Users],
      ['upstreams', 'Upstreams', Network],
    ],
  ],
  [
    'Security',
    [
      ['certificates', 'Certificates', ScrollText],
      ['snis', 'SNIs', Globe],
      ['ca_certificates', 'CA certificates', ShieldCheck],
      ['vaults', 'Vaults', Vault],
      ['keys', 'Keys', KeyRound],
      ['key-sets', 'Key sets', Layers],
    ],
  ],
  ['Tools', [['snapshots', 'Snapshots', Camera]]],
]
export const pages = Object.fromEntries(
  sections.flatMap(([section, items]) =>
    items.map(([key, title, icon]) => [key, { title, icon, section }]),
  ),
)
export const labels = {
  targets: 'Targets',
  health: 'Target health',
  acls: 'ACL groups',
  'key-auth': 'API keys',
  'basic-auth': 'Basic auth',
  'hmac-auth': 'HMAC auth',
  jwt: 'JWT credentials',
  oauth2: 'OAuth clients',
  'mtls-auth': 'mTLS auth',
}
export const singular = {
  services: 'service',
  routes: 'route',
  plugins: 'plugin',
  consumers: 'consumer',
  upstreams: 'upstream',
  certificates: 'certificate',
  snis: 'SNI',
  ca_certificates: 'CA certificate',
  vaults: 'vault',
  keys: 'key',
  'key-sets': 'key set',
  targets: 'target',
  acls: 'ACL group',
}
export function display(row) {
  return (
    row.instance_name ||
    row.name ||
    row.username ||
    row.custom_id ||
    row.target ||
    row.group ||
    row.kid ||
    row.prefix ||
    row.subject_name ||
    row.id
  )
}
