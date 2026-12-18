import { Module } from '@nestjs/common';

import type { Check } from '../check.js';
import { canonicalCheck } from '../checks/canonical.check.js';
import { h1Check } from '../checks/h1.check.js';
import { headingOrderCheck } from '../checks/heading-order.check.js';
import { imgAltCheck } from '../checks/img-alt.check.js';
import { initialRenderCheck } from '../checks/initial-render.check.js';
import { metaDescriptionCheck } from '../checks/meta-description.check.js';
import { robotsDirectivesCheck } from '../checks/robots-directives.check.js';
import { structuredDataCheck } from '../checks/structured-data.check.js';
import { titleCheck } from '../checks/title.check.js';
import { ENGINE_CHECKS, EngineService } from '../service/engine.service.js';

/** The checks the engine runs. Their order does not matter: results are sorted. */
const CHECKS: readonly Check[] = [
  titleCheck,
  metaDescriptionCheck,
  h1Check,
  headingOrderCheck,
  canonicalCheck,
  robotsDirectivesCheck,
  imgAltCheck,
  structuredDataCheck,
  initialRenderCheck,
];

/**
 * Provides EngineService. It depends on no other module: the engine gets
 * plain page data and never fetches anything itself.
 */
@Module({
  providers: [{ provide: ENGINE_CHECKS, useValue: CHECKS }, EngineService],
  exports: [EngineService],
})
export class EngineModule {}
