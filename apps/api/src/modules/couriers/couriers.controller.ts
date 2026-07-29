import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CouriersService } from './couriers.service';
import { CreateCourierDto } from './dto/create-courier.dto';
import { UpdateCourierDto } from './dto/update-courier.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantId } from '../../common/decorators/tenant-id.decorator';

@ApiTags('couriers')
@ApiBearerAuth()
@UseGuards(RolesGuard)
@Roles(UserRole.OWNER, UserRole.STAFF)
@Controller('couriers')
export class CouriersController {
  constructor(private readonly couriers: CouriersService) {}

  @Get()
  list(@TenantId() tenantId: string) {
    return this.couriers.list(tenantId);
  }

  @Roles(UserRole.OWNER)
  @Post()
  create(@TenantId() tenantId: string, @Body() dto: CreateCourierDto) {
    return this.couriers.create(tenantId, dto);
  }

  @Roles(UserRole.OWNER)
  @Patch(':id')
  update(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdateCourierDto) {
    return this.couriers.update(tenantId, id, dto);
  }

  @Roles(UserRole.OWNER)
  @Delete(':id')
  remove(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.couriers.remove(tenantId, id);
  }

  @Roles(UserRole.OWNER)
  @Post(':id/pair-code')
  pairCode(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.couriers.pairCode(tenantId, id);
  }

  @Roles(UserRole.OWNER)
  @Delete(':id/pair')
  unpair(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.couriers.unpair(tenantId, id);
  }
}
