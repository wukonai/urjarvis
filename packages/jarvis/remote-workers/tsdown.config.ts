import { clientBundle } from '../../client/tsdown.client.ts'

// The Host half (src/index.ts) is the remote workers service, so it is built in the Host phase.
export default clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })
