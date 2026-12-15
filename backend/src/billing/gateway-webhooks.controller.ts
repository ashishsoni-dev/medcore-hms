import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { AuthFlow } from '../auth/roles.guard';
import { receiveGatewayWebhook, type WebhookHttpRequest } from './gateway-webhook-http';

@Controller('payments/webhook')
export class GatewayWebhooksController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Post('stripe')
  @HttpCode(200)
  @AuthFlow()
  async stripe(@Req() req: WebhookHttpRequest, @Body() raw: unknown) {
    return receiveGatewayWebhook(this.runtime.db, this.runtime.gateways, 'STRIPE', req, raw);
  }
  @Post('razorpay')
  @HttpCode(200)
  @AuthFlow()
  async razorpay(@Req() req: WebhookHttpRequest, @Body() raw: unknown) {
    return receiveGatewayWebhook(this.runtime.db, this.runtime.gateways, 'RAZORPAY', req, raw);
  }
}
