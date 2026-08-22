import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  InternalServerErrorException,
  Logger,
  Post,
  Query,
  RawBodyRequest,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { PaymentsService } from './payments.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';

@ApiTags('payments')
@Controller('payments/connect')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);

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
  // Fora do limitador global (100/min por IP): uma rajada de eventos do Connect
  // vem toda do mesmo IP e um 429 atrasaria pedidos já pagos a chegar à cozinha.
  @SkipThrottle()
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
      // O que nunca pode acontecer é responder 200 a um evento que não foi
      // processado: o Stripe dava-o por entregue e o pagamento por confirmar
      // desaparecia em silêncio. Como ele repete a entrega em QUALQUER resposta
      // não-2xx, o evento não se perde em nenhum destes caminhos.
      if (err instanceof HttpException) throw err; // ex.: 503 por falta de config
      if (err instanceof Stripe.errors.StripeSignatureVerificationError) {
        throw new BadRequestException('Assinatura do webhook inválida.');
      }
      // Falha real a confirmar o pagamento (BD em baixo, bug, erro do gateway):
      // o Nest não regista HttpExceptions, por isso a causa fica logada aqui e
      // sobe como 500 — nunca disfarçada de assinatura inválida.
      const causa = err instanceof Error ? err : new Error(String(err));
      this.logger.error(`Falha a processar o webhook do Connect: ${causa.message}`, causa.stack);
      throw new InternalServerErrorException('Erro a processar o webhook do Connect.');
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
