import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fixturePath } from './support/fixturePath'

export default async function cleanupFixtures() {
  await rm(dirname(fixturePath()), { recursive: true, force: true })
}
