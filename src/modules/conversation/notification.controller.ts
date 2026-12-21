import { Controller, Get, Post, Delete, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { CurrentApiKey, RequireRole, OwnBusinessAdmin } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { NotificationService } from './notification.service';
import { numberLimit } from '../../common/security/session-scope';
import { queryWindow } from '../../common/utils/paginate';

type ScopedKey = { businessId?: string; allowedSessions?: string[] | null; numberLimit?: string[] | null };

@ApiTags('notifications')
@Controller('notifications')
@RequireActiveBusiness()
export class NotificationController {
  constructor(private readonly service: NotificationService) {}

  private getBusinessId(apiKey: ScopedKey): string {
    return apiKey.businessId ?? '';
  }

  @Get()
  @ApiOperation({ summary: 'List notifications' })
  @ApiResponse({ status: 200, description: 'List of notifications' })
  findAll(
    @CurrentApiKey() apiKey: ScopedKey,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.findAll(this.getBusinessId(apiKey), {
      numbers: numberLimit(apiKey),
      unreadOnly: unreadOnly === 'true',
      ...queryWindow(limit, offset),
    });
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Get unread notification count' })
  async getUnreadCount(@CurrentApiKey() apiKey: ScopedKey) {
    const count = await this.service.getUnreadCount(this.getBusinessId(apiKey), numberLimit(apiKey));
    return { count };
  }

  @Post(':id/read')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark notification as read' })
  markAsRead(@CurrentApiKey() apiKey: ScopedKey, @Param('id') id: string) {
    return this.service.markAsRead(id, this.getBusinessId(apiKey), numberLimit(apiKey));
  }

  @Post('read-all')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all notifications as read' })
  async markAllRead(@CurrentApiKey() apiKey: ScopedKey) {
    await this.service.markAllRead(this.getBusinessId(apiKey), numberLimit(apiKey));
    return { success: true };
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete notification' })
  async delete(@CurrentApiKey() apiKey: ScopedKey, @Param('id') id: string) {
    await this.service.delete(id, this.getBusinessId(apiKey), numberLimit(apiKey));
  }

  @Delete()
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete all notifications' })
  async deleteAll(@CurrentApiKey() apiKey: ScopedKey) {
    await this.service.deleteAll(this.getBusinessId(apiKey), numberLimit(apiKey));
  }
}
