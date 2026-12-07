export const EXTERNAL_AIR_OPERATION = 'qa:external-air'

export function isExternalAirOperation(value: string): boolean {
  return value.replace(/^stack:/, '') === EXTERNAL_AIR_OPERATION
}

export function isPhantomQaOperation(value: string): boolean {
  return [EXTERNAL_AIR_OPERATION, 'qa:water-phantom', 'qa:water-accuracy', 'qa:water-uniformity']
    .includes(value.replace(/^stack:/, ''))
}
