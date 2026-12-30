import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { returnOriginFor } from '../../integrations/google/google.controller';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { CreateConnectionDto, ListCallsDto, ListJobsDto, UpdateConnectionDto } from './dto/seller-connection.dto';
import { loginRedirectUri, setLoginCookie } from './seller-callback.controller';
import { SellerConnectionsService } from './seller-connections.service';
import { SellerJobsService } from './seller-jobs.service';
import { SellerSyncService } from './seller-sync.service';

@Controller('seller-hub/connections')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerConnectionsController {
  constructor(
    private readonly connections: SellerConnectionsService,
    private readonly jobs: SellerJobsService,
    private readonly sync: SellerSyncService,
  ) {}

  @Get('adapters')
  @SellerRoute('connections')
  @ApiOperation({ summary: 'The kinds of connection this server has, and the fields each one asks for' })
  adapters(@Req() req: Request) {
    return this.connections.adapters(loginRedirectUri(req));
  }

  @Get()
  @SellerRoute('connections')
  @ApiOperation({ summary: 'List the connections; of the secrets only which ones are filled in' })
  async list(@Seller() seller: SellerContext) {
    return this.connections.list(seller.businessId);
  }

  @Post()
  @SellerRoute('connections')
  @ApiOperation({ summary: 'Add a connection (at most 20) and check it' })
  async create(@Seller() seller: SellerContext, @Body() dto: CreateConnectionDto) {
    return this.connections.create(seller.businessId, dto);
  }

  @Get('jobs')
  @SellerRoute('connections')
  @ApiOperation({ summary: 'List the jobs, newest first, 50 a page' })
  async listJobs(@Seller() seller: SellerContext, @Query() query: ListJobsDto) {
    return this.jobs.list(seller.businessId, query);
  }

  @Post('jobs/run')
  @SellerRoute('connections')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run the waiting jobs now, for at most about 15 seconds' })
  async runJobs(@Seller() seller: SellerContext) {
    return this.sync.runNow(seller.businessId);
  }

  @Post('jobs/:id/retry')
  @SellerRoute('connections')
  @HttpCode(200)
  @ApiOperation({ summary: 'Put a job that stopped back in the queue' })
  async retryJob(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.retry(seller.businessId, id);
  }

  @Post('jobs/:id/cancel')
  @SellerRoute('connections')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a waiting job; the same value is not queued again by itself' })
  async cancelJob(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.cancel(seller.businessId, id);
  }

  @Get('calls')
  @SellerRoute('connections')
  @ApiOperation({ summary: 'List the calls to marketplaces, newest first, 50 a page' })
  async calls(@Seller() seller: SellerContext, @Query() query: ListCallsDto) {
    return this.connections.callLog(seller.businessId, query);
  }

  @Put(':id')
  @SellerRoute('connections')
  @ApiOperation({ summary: 'Change a connection, or switch it on or off' })
  async update(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateConnectionDto,
  ) {
    return this.connections.update(seller.businessId, id, dto);
  }

  @Delete(':id')
  @SellerRoute('connections')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a connection with its keys, jobs and call log' })
  async remove(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.connections.remove(seller.businessId, id);
  }

  @Post(':id/check')
  @SellerRoute('connections')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ask the marketplace now whether the connection works' })
  async check(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.connections.check(seller.businessId, id);
  }

  @Post(':id/sync')
  @SellerRoute('connections')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send everything that differs and read the orders now, for at most about 15 seconds' })
  async syncNow(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.sync.syncNow(seller.businessId, id);
  }

  @Get(':id/login')
  @SellerRoute('connections')
  @ApiOperation({ summary: "The address of the marketplace's login page; open it in the same browser" })
  async login(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { url, state } = await this.connections.startLogin(
      seller.businessId,
      id,
      loginRedirectUri(req),
      returnOriginFor(req),
    );
    setLoginCookie(req, res, state);
    return { url };
  }
}
