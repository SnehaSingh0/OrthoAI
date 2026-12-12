import dotenv from 'dotenv'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const backendEnvironmentPath = resolve(backendRoot, '.env')
const workingDirectoryEnvironmentPath = resolve(process.cwd(), '.env')

dotenv.config({ path: backendEnvironmentPath })
if (workingDirectoryEnvironmentPath !== backendEnvironmentPath) {
  dotenv.config({ path: workingDirectoryEnvironmentPath })
}
