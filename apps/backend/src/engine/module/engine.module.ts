import { Module } from '@nestjs/common';

import { FetcherModule } from '../../fetcher/module/fetcher.module.js';
import { SafeFetcherService } from '../../fetcher/service/safe-fetcher.service.js';

import type { Check } from '../check.js';
import { createBrokenLinksCheck } from '../checks/broken-links.check.js';
import { canonicalCheck } from '../checks/canonical.check.js';
import { h1Check } from '../checks/h1.check.js';
import { headingOrderCheck } from '../checks/heading-order.check.js';
import { imgAltCheck } from '../checks/img-alt.check.js';
import { initialRenderCheck } from '../checks/initial-render.check.js';
import { metaDescriptionCheck } from '../checks/meta-description.check.js';
import { robotsDirectivesCheck } from '../checks/robots-directives.check.js';
import { structuredDataCheck } from '../checks/structured-data.check.js';
import { titleCheck } from '../checks/title.check.js';
import { createSafeLinkChecker } from '../link-checker.js';
import { ENGINE_CHECKS, EngineService } from '../service/engine.service.js';

/**
 * The pure checks the engine runs. Their order does not matter: results
 * are sorted.
 */
const PURE_CHECKS: readonly Check[] = [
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
 * Provides EngineService. The engine gets plain page data and never fetches
 * the page itself; the one exception is broken_links, whose LinkChecker
 * sends every link check through SafeFetcher (FetcherModule, strict policy).
 */
@Module({
  imports: [FetcherModule],
  providers: [
    {
      provide: ENGINE_CHECKS,
      inject: [SafeFetcherService],
      useFactory: (fetcher: SafeFetcherService): readonly Check[] => [
        ...PURE_CHECKS,
        createBrokenLinksCheck(createSafeLinkChecker(fetcher)),
      ],
    },
    EngineService,
  ],
  exports: [EngineService],
})
export class EngineModule {}
