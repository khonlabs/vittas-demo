import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectClickHouse } from '@vittas/clickhouse'
import type { CreatedProject, Project } from '@vittas/contracts'
import { $ } from 'bun'
import type { TestDisk } from './disk'

const COMPOSE_FILE = join(import.meta.dir, '../../docker-compose.yml')
const VOLUMES = ['data', 'postgres', 'clickhouse']
const ACCOUNT = { name: 'Dev', email: 'dev@example.com', password: 'correct-horse-battery' }

type Options = {
  /** Lets two installations run next to each other, and next to any other on this machine */
  name: string
  webPort: number
  ingestPort: number
  /** Instead of the disk of the machine */
  disk?: TestDisk
}

type ApiOptions = { cookie?: string; body?: object; method?: string }

/** An installation as users have it: docker-compose.yml alone in a folder. `docker compose build` makes its image. */
export async function createInstallation({ name, webPort, ingestPort, disk }: Options) {
  const folder = await mkdtemp(join(tmpdir(), `${name}-`))
  await cp(COMPOSE_FILE, join(folder, 'docker-compose.yml'))
  // Tests look into ClickHouse. YAML can be written as JSON.
  const override = { services: { clickhouse: { ports: ['127.0.0.1::8123'] } }, volumes: {} }
  if (disk) {
    await mkdir(disk.path, { recursive: true })
    for (const volume of VOLUMES) await mkdir(join(disk.path, volume))
    // Docker does this by itself for its own volumes
    await $`chown 1000:1000 ${join(disk.path, 'data')}`
    override.volumes = Object.fromEntries(
      VOLUMES.map((volume) => [
        volume,
        {
          driver: 'local',
          driver_opts: { type: 'none', o: 'bind', device: join(disk.path, volume) },
        },
      ]),
    )
  }
  await Bun.write(join(folder, 'docker-compose.override.yml'), JSON.stringify(override))

  const env = {
    ...process.env,
    COMPOSE_PROJECT_NAME: name,
    WEB_PORT: String(webPort),
    INGEST_PORT: String(ingestPort),
  }
  /** Runs a script in the folder of the installation, the way a person does */
  const sh = (script: string) => $`sh -c ${script}`.cwd(folder).env(env).quiet()
  const compose = (...args: string[]) => $`docker compose ${args}`.cwd(folder).env(env).quiet()
  const web = `http://localhost:${webPort}`
  await compose('down', '--volumes')

  return {
    folder,
    web,
    ingest: `http://localhost:${ingestPort}`,
    sh,
    compose,
    async clickhouse() {
      const address = (await compose('port', 'clickhouse', '8123').text()).trim()
      return connectClickHouse({
        url: `http://${address}`,
        username: 'vittas',
        password: 'vittas',
        database: 'vittas',
      })
    },
    /** One request to the API. Fails with the answer when it is not a success. */
    async api<T>(path: string, { cookie = '', body, method = body ? 'POST' : 'GET' }: ApiOptions = {}) {
      const response = await fetch(`${web}/api${path}`, {
        method,
        headers: { cookie, origin: web, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
      const data = response.status === 204 ? null : await response.json()
      return { data: data as T, cookie: cookieOf(response) }
    },
    async remove() {
      await compose('down', '--volumes')
      await rm(folder, { recursive: true })
    },
  }
}
export type Installation = Awaited<ReturnType<typeof createInstallation>>

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')

/** The first person creates an account, an organization and a project */
export async function setUp({ api }: Installation, { email = ACCOUNT.email, project = 'Shop' } = {}) {
  const { cookie } = await api('/sign-up', { body: { ...ACCOUNT, email } })
  const organization = await api<{ id: string }>('/organizations', { cookie, body: { name: 'Team' } })
  const created = await api<CreatedProject>(`/organizations/${organization.data.id}/projects`, {
    cookie,
    body: { name: project },
  })
  const projects = await api<Project[]>('/projects', { cookie })
  return { cookie, projectId: projects.data[0]!.id, apiKey: created.data.apiKey.secret }
}
