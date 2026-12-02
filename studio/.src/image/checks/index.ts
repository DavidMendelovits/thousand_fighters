// The free checks, in the order they run. To add one: write a QaCheck in this folder and add it to this list.
import { anchorCheck } from './anchor'
import { backgroundCheck } from './background'
import { boxFitCheck } from './boxfit'
import { consistencyCheck } from './consistency'
import { contourCheck } from './contour'
import { motionCheck } from './motion'
import { scaleCheck } from './scale'
import type { QaCheck } from './types'

export const FREE_CHECKS: QaCheck[] = [
  scaleCheck,
  anchorCheck,
  contourCheck,
  boxFitCheck,
  backgroundCheck,
  consistencyCheck,
  motionCheck,
]

export * from './types'
export { anchorCheck, backgroundCheck, boxFitCheck, consistencyCheck, contourCheck, motionCheck, scaleCheck }
