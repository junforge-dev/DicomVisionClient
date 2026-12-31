// Use the requested build profile as the expectation, independent of what the page renders.
const pacs = process.env.VITE_WEB_PACS_ENABLED
export const expectMobilePacs = pacs === undefined || /^(1|true|on|yes|y|t)$/i.test(pacs.trim())
export const mobileSourceActions = [
  'mobile-load-demo',
  'mobile-load-files',
  'mobile-load-local',
  ...(expectMobilePacs ? ['mobile-open-pacs'] : [])
]
