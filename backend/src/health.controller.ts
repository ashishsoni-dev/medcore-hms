import { Controller, Get } from '@nestjs/common';
import { AuthFlow } from './auth/roles.guard';
import type { HealthResponse } from '@medcore/types';

@Controller('health')
export class HealthController {
  @Get()
  @AuthFlow()
  check(): HealthResponse {
    return { status: 'ok', service: 'medcore-api' };
  }
}
