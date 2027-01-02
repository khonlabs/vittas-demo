/** Older attribute names that much instrumentation still sends, and their names in the stable semantic conventions */
const RENAMED = new Map(
  Object.entries({
    'http.method': 'http.request.method',
    'http.status_code': 'http.response.status_code',
    'http.request_content_length': 'http.request.body.size',
    'http.response_content_length': 'http.response.body.size',
    'http.response.header.content_type': 'http.response.header.content-type',
    'http.target': 'url.path',
    'http.url': 'url.full',
    'net.peer.name': 'server.address',
    'db.system': 'db.system.name',
    'db.statement': 'db.query.text',
    'db.name': 'db.namespace',
    'db.operation': 'db.operation.name',
    'messaging.destination': 'messaging.destination.name',
  }),
)

/** The rest of the system knows one name, whichever instrumentation version the app uses */
export const stableName = (key: string) => RENAMED.get(key) ?? key
