import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { TenantsService } from './tenants.service';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { SetOpeningHoursDto } from './dto/opening-hours.dto';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { AccountId } from '../../common/decorators/account-id.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../../common/types/authenticated-user';

@ApiTags('tenants')
@Controller()
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  /** Lista de lojas visíveis — usada pelo sitemap. */
  @Public()
  @Get('public/stores')
  listStores() {
    return this.tenants.listPublicStores();
  }

  /** Loja pública — usada pelo storefront. */
  @Public()
  @Get('public/stores/:slug')
  getStore(@Param('slug') slug: string) {
    return this.tenants.getPublicBySlug(slug);
  }

  // ----- Restaurante autenticado (dashboard) -----

  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER, UserRole.STAFF, UserRole.KITCHEN, UserRole.COURIER)
  @Get('tenants/me')
  getMine(@TenantId() tenantId: string, @CurrentUser() user: AuthenticatedUser) {
    // KITCHEN e COURIER usam a mesma projeção mínima — sem subscrição/dados de conta
    return this.tenants.getMine(tenantId, user.role === UserRole.KITCHEN || user.role === UserRole.COURIER);
  }

  /** Unidades da conta do dono (para o seletor de loja). */
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER, UserRole.STAFF)
  @Get('tenants/mine')
  listMine(@AccountId() accountId: string) {
    return this.tenants.listMine(accountId);
  }

  /** Cria uma nova unidade na conta (fica PENDING até o admin ativar). */
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Post('tenants')
  create(@AccountId() accountId: string, @Body() dto: CreateTenantDto) {
    return this.tenants.createTenant(accountId, dto);
  }

  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Patch('tenants/me')
  updateMine(@TenantId() tenantId: string, @Body() dto: UpdateTenantDto) {
    return this.tenants.updateMine(tenantId, dto);
  }

  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER, UserRole.STAFF, UserRole.KITCHEN)
  @Get('tenants/me/hours')
  getHours(@TenantId() tenantId: string) {
    return this.tenants.getMyHours(tenantId);
  }

  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Put('tenants/me/hours')
  setHours(@TenantId() tenantId: string, @Body() dto: SetOpeningHoursDto) {
    return this.tenants.setMyHours(tenantId, dto.hours);
  }

  /** Gera o código de emparelhamento do tablet de cozinha (uso-único, ~10 min). */
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Post('tenants/me/kitchen/pair-code')
  kitchenPairCode(@TenantId() tenantId: string) {
    return this.tenants.generateKitchenPairCode(tenantId);
  }

  /** Estado do emparelhamento da cozinha. */
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Get('tenants/me/kitchen')
  kitchenStatus(@TenantId() tenantId: string) {
    return this.tenants.kitchenStatus(tenantId);
  }

  /** Desemparelha o tablet de cozinha (revoga as sessões). */
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Delete('tenants/me/kitchen')
  kitchenUnpair(@TenantId() tenantId: string) {
    return this.tenants.unpairKitchen(tenantId);
  }
}
