import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CouriersService } from './couriers.service';
import { UpdateStatusDto } from '../orders/dto/update-status.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';

@ApiTags('courier')
@ApiBearerAuth()
@UseGuards(RolesGuard)
@Roles(UserRole.COURIER)
@Controller('courier')
export class CourierOrdersController {
  constructor(private readonly couriers: CouriersService) {}

  @Get('orders')
  myOrders(@CurrentUser() user: AuthenticatedUser, @TenantId() tenantId: string) {
    return this.couriers.myOrders(user.userId, tenantId);
  }

  @Patch('orders/:id/status')
  myOrderStatus(
    @CurrentUser() user: AuthenticatedUser,
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateStatusDto,
  ) {
    return this.couriers.myOrderStatus(user.userId, tenantId, id, dto.status);
  }
}
