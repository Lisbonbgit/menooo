import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  Post,
  Query,
  RawBodyRequest,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import type { Request, Response } from 'express';
import { PaymentsService } from './payments.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';

@ApiTags('payments')
@Controller('payments/connect')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** Devolve o link do Stripe onde o dono liga a conta dele. */
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Post('onboard')
  onboard(@TenantId() tenantId: string) {
    return this.payments.startOnboarding(tenantId);
  }

  /** O Stripe devolve aqui o dono depois de ligar a conta — segue para o painel. */
  @Public()
  @Get('callback')
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const base = process.env.DASHBOARD_URL ?? 'http://187.124.4.163:8081';
    const result = await this.payments.handleOauthCallback(code, state);
    const ok = 'tenantId' in result;
    res.redirect(`${base}/settings?connect=${ok ? 'success' : 'error'}`);
  }

  /** Chamado pelo Stripe (assinado) — nunca pelo browser. */
  @Public()
  @Post('webhook')
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') sig?: string,
  ) {
    if (!sig || !req.rawBody) {
      throw new BadRequestException('Pedido de webhook inválido.');
    }
    try {
      await this.payments.handleConnectWebhook(req.rawBody, sig);
    } catch (err) {
      // Falta de configuração (503) e afins passam tal e qual; a assinatura
      // inválida vem crua do SDK do Stripe e tem de virar 400 — nunca 200,
      // senão um pagamento por confirmar desaparecia em silêncio.
      if (err instanceof HttpException) throw err;
      throw new BadRequestException('Assinatura do webhook inválida.');
    }
    return { received: true };
  }

  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Get('status')
  status(@TenantId() tenantId: string) {
    return this.payments.getStatus(tenantId);
  }

  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Delete()
  async disconnect(@TenantId() tenantId: string) {
    await this.payments.disconnect(tenantId);
    return { ok: true };
  }
}
