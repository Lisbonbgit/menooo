import { Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { generatePairCode, PAIR_CODE_TTL_MS } from '../../common/pair-code.util';
import { CreateCourierDto } from './dto/create-courier.dto';
import { UpdateCourierDto } from './dto/update-courier.dto';

@Injectable()
export class CouriersService {
  constructor(private readonly prisma: PrismaService) {}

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
}
