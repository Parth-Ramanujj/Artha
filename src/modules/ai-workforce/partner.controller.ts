import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentApiKey, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { CreateCustomerDto, HireDto } from './ai-workforce.dto';

/**
 * The partner (reseller) API. A partner key creates the partner's own customers and hires agents for
 * them; each hire is paid from the partner's wallet and returns that customer's agent API key.
 * Partners only ever see their own customers and hires.
 */
@ApiTags('ai-workforce-partner')
@Controller('ai-workforce/partner')
@RequireRole(ApiKeyRole.OPERATOR)
export class PartnerController {
  constructor(private readonly workforce: AiWorkforceService) {}

  @Get('me')
  @ApiOperation({ summary: 'Your account: wallet balance, customer limit and your price per agent and plan' })
  async me(@CurrentApiKey() key?: ApiKey) {
    return this.workforce.partnerOverview(await this.workforce.partnerForKey(key));
  }

  @Get('customers')
  @ApiOperation({ summary: 'Your customers' })
  async customers(@CurrentApiKey() key?: ApiKey) {
    return this.workforce.listCustomers((await this.workforce.partnerForKey(key)).id);
  }

  @Post('customers')
  @ApiOperation({ summary: 'Add a customer (counts toward your customer limit)' })
  async createCustomer(@Body() dto: CreateCustomerDto, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.createCustomer(await this.workforce.partnerForKey(key), dto);
  }

  @Get('hires')
  @ApiOperation({ summary: 'Your hires and their status (active, expired, stopped)' })
  async hires(@CurrentApiKey() key?: ApiKey) {
    return this.workforce.listHires(await this.workforce.partnerForKey(key));
  }

  @Post('hires')
  @ApiOperation({
    summary:
      'Hire an agent for one of your customers. Charged to your wallet; returns the customer’s agent API key once',
  })
  async hire(@Body() dto: HireDto, @CurrentApiKey() key?: ApiKey) {
    const partner = await this.workforce.partnerForKey(key);
    return this.workforce.hire({ customerBusinessId: dto.customerId, agentId: dto.agentId, days: dto.days }, partner);
  }

  @Post('hires/:id/renew')
  @ApiOperation({ summary: 'Extend a hire by its own length; charged to your wallet' })
  async renew(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.renew(id, await this.workforce.partnerForKey(key));
  }

  @Post('hires/:id/stop')
  @ApiOperation({ summary: 'Stop a hire now: its API key stops working for good (no refund)' })
  async stop(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.stop(id, await this.workforce.partnerForKey(key));
  }
}
