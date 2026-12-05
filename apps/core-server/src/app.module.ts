import { Module } from '@nestjs/common';
import { AssetStorageService } from './assets/asset-storage.service.js';
import { AssetsController } from './assets/assets.controller.js';
import { CodingAgentService } from './design/coding-agent.service.js';
import { DesignController } from './design/design.controller.js';
import { EvalsController } from './evals/evals.controller.js';
import { EvalsService } from './evals/evals.service.js';
import { PagesController } from './pages/pages.controller.js';
import { PagesService } from './pages/pages.service.js';
import { LocalStoreService } from './storage/local-store.service.js';

@Module({
  controllers: [DesignController, PagesController, AssetsController, EvalsController],
  providers: [
    LocalStoreService,
    AssetStorageService,
    CodingAgentService,
    PagesService,
    EvalsService,
  ],
})
export class AppModule {}
