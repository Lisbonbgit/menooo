import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { generatePairCode, PAIR_CODE_TTL_MS } from '../../common/pair-code.util';
import { CreateCourierDto } from './dto/create-courier.dto';
import { UpdateCourierDto } from './dto/update-courier.dto';
import { OrdersService } from '../orders/orders.service';

@Injectable()
export class CouriersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  async list(tenantId: string) {
    const rows = await this.prisma.courier.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: {
        user: {
          select: {
            refreshTokens: {
              where: { revokedAt: null, expiresAt: { gt: new Date() } },
              select: { id: true },
            },
          },
        },
      },
    });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      active: c.active,
      sortOrder: c.sortOrder,
      paired: (c.user?.refreshTokens.length ?? 0) > 0,
      pairedAt: c.pairedAt,
      pendingCode: !!c.pairId && !!c.pairExpiresAt && c.pairExpiresAt.getTime() > Date.now(),
    }));
  }

  async create(tenantId: string, dto: CreateCourierDto) {
    const max = await this.prisma.courier.aggregate({ where: { tenantId }, _max: { sortOrder: true } });
    const courier = await this.prisma.courier.create({
      data: {
        tenantId,
        name: dto.name.trim(),
        phone: dto.phone?.trim() || null,
        sortOrder: (max._max.sortOrder ?? 0) + 1,
      },
    });
    return {
      id: courier.id,
      name: courier.name,
      phone: courier.phone,
      active: courier.active,
      sortOrder: courier.sortOrder,
      paired: false,
      pairedAt: null,
      pendingCode: false,
    };
  }

  async update(tenantId: string, id: string, dto: UpdateCourierDto) {
    const data: Prisma.CourierUpdateManyMutationInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.phone !== undefined) data.phone = dto.phone?.trim() || null;
    if (dto.active !== undefined) data.active = dto.active;
    const res = await this.prisma.courier.updateMany({ where: { id, tenantId }, data });
    if (res.count === 0) throw new NotFoundException('Estafeta não encontrado.');
    return { ok: true };
  }

  async remove(tenantId: string, id: string) {
    // revoga a sessão do estafeta (se emparelhado) antes de apagar — atómico
    const courier = await this.prisma.courier.findFirst({ where: { id, tenantId }, select: { userId: true } });
    if (!courier) throw new NotFoundException('Estafeta não encontrado.');
    await this.prisma.$transaction([
      ...(courier.userId ? [this.prisma.refreshToken.deleteMany({ where: { userId: courier.userId } })] : []),
      this.prisma.courier.deleteMany({ where: { id, tenantId } }),
    ]);
    return { ok: true };
  }

  async pairCode(tenantId: string, id: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { id: pairId, secret, display } = generatePairCode();
      try {
        const res = await this.prisma.courier.updateMany({
          where: { id, tenantId },
          data: {
            pairId,
            pairHash: await argon2.hash(secret),
            pairExpiresAt: new Date(Date.now() + PAIR_CODE_TTL_MS),
            pairAttempts: 0,
          },
        });
        if (res.count === 0) throw new NotFoundException('Estafeta não encontrado.');
        return { display };
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
    throw new Error('Não foi possível gerar o código. Tenta de novo.');
  }

  async unpair(tenantId: string, id: string) {
    const courier = await this.prisma.courier.findFirst({ where: { id, tenantId }, select: { userId: true } });
    if (!courier) throw new NotFoundException('Estafeta não encontrado.');
    await this.prisma.$transaction([
      ...(courier.userId ? [this.prisma.refreshToken.deleteMany({ where: { userId: courier.userId } })] : []),
      this.prisma.courier.updateMany({
        where: { id, tenantId },
        data: { pairId: null, pairHash: null, pairExpiresAt: null, pairAttempts: 0 },
      }),
    ]);
    return { ok: true };
  }

  // ==========================================================================
  // Sessão do estafeta (app pareada) — vê e atualiza só os SEUS pedidos
  // ==========================================================================

  private async resolveCourier(userId: string, tenantId: string) {
    const courier = await this.prisma.courier.findFirst({ where: { userId, tenantId }, select: { id: true } });
    if (!courier) throw new ForbiddenException('Sessão de estafeta inválida.');
    return courier.id;
  }

  async myOrders(userId: string, tenantId: string) {
    const courierId = await this.resolveCourier(userId, tenantId);
    return this.prisma.order.findMany({
      where: { tenantId, courierId, status: { in: [OrderStatus.READY, OrderStatus.OUT_FOR_DELIVERY] } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, number: true, status: true, type: true, createdAt: true,
        customerName: true, customerPhone: true,
        deliveryAddress: true, deliveryCity: true, deliveryZipCode: true, notes: true,
        total: true, paymentMethod: true, changeFor: true,
        items: { select: { name: true, quantity: true, modifiers: { select: { name: true } } } },
      },
    });
  }

  async myOrderStatus(userId: string, tenantId: string, id: string, status: OrderStatus) {
    const courierId = await this.resolveCourier(userId, tenantId);
    if (status !== OrderStatus.OUT_FOR_DELIVERY && status !== OrderStatus.COMPLETED) {
      throw new BadRequestException('Estado não permitido.');
    }
    const owns = await this.prisma.order.findFirst({ where: { id, tenantId, courierId }, select: { id: true } });
    if (!owns) throw new NotFoundException('Encomenda não encontrada.');
    return this.orders.updateStatus(tenantId, id, status); // reusa transições + emails + socket
  }
}
