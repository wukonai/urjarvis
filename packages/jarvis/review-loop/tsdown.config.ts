import { clientBundle } from '../../client/tsdown.client.ts'

// The Host half (src/index.ts) is the review loop's Remote, so it is built in the Host phase.
export default clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })
