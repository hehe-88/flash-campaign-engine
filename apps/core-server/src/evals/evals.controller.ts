import { Body, Controller, Get, Inject, Post, Query } from '@nestjs/common';
import { EvalsService } from './evals.service.js';

@Controller('api/evals')
export class EvalsController {
  constructor(@Inject(EvalsService) private readonly evalsService: EvalsService) {}

  @Get('summary')
  getSummary() {
    return this.evalsService.getSummary();
  }

  @Get('runs')
  listRuns(@Query('suite') suite?: string, @Query('limit') limit?: string) {
    return this.evalsService.listRuns(suite || undefined, limit ? Number(limit) : 20);
  }

  @Post('runs')
  createRun(@Body() body: unknown) {
    return this.evalsService.createRun(body);
  }

  @Post('run')
  async triggerRun() {
    return this.evalsService.triggerPlatformEval();
  }
}
