import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { CouriersService } from './couriers.service';

jest.mock('../../common/pair-code.util', () => ({
  generatePairCode: jest.fn(),
  PAIR_CODE_TTL_MS: 10 * 60 * 1000,
}));
jest.mock('argon2', () => ({ hash: jest.fn().mockResolvedValue('hashed-secret') }));

import { generatePairCode } from '../../common/pair-code.util';
import * as argon2 from 'argon2';

function make() {
  const prisma = {
    courier: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      aggregate: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    order: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    refreshToken: {
      deleteMany: jest.fn(),
    },
    // $transaction real do Prisma recebe um array de promises já "disparadas" (os
    // jest.fn() acima já foram chamados ao construir o array); aqui só as aguardamos.
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  };
  const orders = {
    updateStatus: jest.fn(),
  };
  const svc = new CouriersService(prisma as any, orders as any);
  return { svc, prisma, orders };
}

// P2002 real do Prisma exige um construtor com `code`/`clientVersion` — replicamos o mínimo aqui.
function p2002() {
  return new Prisma.PrismaClientKnownRequestError('unique constraint', {
    code: 'P2002',
    clientVersion: '6.0.0',
  });
}

describe('CouriersService', () => {
  afterEach(() => jest.clearAllMocks());

  describe('list', () => {
    it('marca paired=true só quando há refreshTokens ativos, e pendingCode conforme pairId + validade', async () => {
      const { svc, prisma } = make();
      prisma.courier.findMany.mockResolvedValue([
        {
          id: 'c1',
          name: 'Zé',
          phone: '912345678',
          active: true,
          sortOrder: 1,
          pairedAt: null,
          pairId: 'ABCD',
          pairExpiresAt: new Date(Date.now() + 5 * 60 * 1000), // ainda válido
          user: { refreshTokens: [{ id: 'rt1' }] },
        },
        {
          id: 'c2',
          name: 'Ana',
          phone: null,
          active: true,
          sortOrder: 2,
          pairedAt: null,
          pairId: null,
          pairExpiresAt: null,
          user: null,
        },
        {
          id: 'c3',
          name: 'Rui',
          phone: null,
          active: true,
          sortOrder: 3,
          pairedAt: null,
          pairId: 'EXPI',
          pairExpiresAt: new Date(Date.now() - 60 * 1000), // já expirou
          user: null,
        },
      ]);
      const rows = await svc.list('t1');
      expect(prisma.courier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 't1' } }),
      );
      expect(rows[0]).toEqual(
        expect.objectContaining({ id: 'c1', paired: true, pendingCode: true }),
      );
      expect(rows[1]).toEqual(
        expect.objectContaining({ id: 'c2', paired: false, pendingCode: false }),
      );
      // código gerado mas com pairExpiresAt no passado → já não deve contar como pendente
      expect(rows[2]).toEqual(
        expect.objectContaining({ id: 'c3', paired: false, pendingCode: false }),
      );
    });
  });

  describe('create', () => {
    it('usa max(sortOrder)+1 e faz trim ao nome/telefone', async () => {
      const { svc, prisma } = make();
      prisma.courier.aggregate.mockResolvedValue({ _max: { sortOrder: 4 } });
      prisma.courier.create.mockResolvedValue({
        id: 'c9',
        name: 'Novo Estafeta',
        phone: '910000000',
        active: true,
        sortOrder: 5,
      });
      const res = await svc.create('t1', { name: '  Novo Estafeta  ', phone: '  910000000  ' } as any);
      expect(prisma.courier.create).toHaveBeenCalledWith({
        data: { tenantId: 't1', name: 'Novo Estafeta', phone: '910000000', sortOrder: 5 },
      });
      expect(res).toEqual(
        expect.objectContaining({ id: 'c9', paired: false, pendingCode: false, sortOrder: 5 }),
      );
    });

    it('sortOrder=1 quando ainda não há estafetas (max null)', async () => {
      const { svc, prisma } = make();
      prisma.courier.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      prisma.courier.create.mockResolvedValue({ id: 'c1', name: 'A', phone: null, active: true, sortOrder: 1 });
      await svc.create('t1', { name: 'A' } as any);
      expect(prisma.courier.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ sortOrder: 1 }) }),
      );
    });
  });

  describe('update', () => {
    it('atualiza só os campos definidos, isolado por tenantId', async () => {
      const { svc, prisma } = make();
      prisma.courier.updateMany.mockResolvedValue({ count: 1 });
      const res = await svc.update('t1', 'c1', { active: false } as any);
      expect(prisma.courier.updateMany).toHaveBeenCalledWith({
        where: { id: 'c1', tenantId: 't1' },
        data: { active: false },
      });
      expect(res).toEqual({ ok: true });
    });

    it('lança NotFoundException quando count=0 (não pertence ao tenant ou não existe)', async () => {
      const { svc, prisma } = make();
      prisma.courier.updateMany.mockResolvedValue({ count: 0 });
      await expect(svc.update('t1', 'other-tenant-id', { active: false } as any)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('remove', () => {
    it('revoga os refreshTokens do user emparelhado antes de apagar o estafeta', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue({ userId: 'u1' });
      prisma.courier.deleteMany.mockResolvedValue({ count: 1 });
      const res = await svc.remove('t1', 'c1');
      expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
      expect(prisma.courier.deleteMany).toHaveBeenCalledWith({ where: { id: 'c1', tenantId: 't1' } });
      expect(res).toEqual({ ok: true });
    });

    it('não toca em refreshToken quando o estafeta nunca foi emparelhado (userId null)', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue({ userId: null });
      prisma.courier.deleteMany.mockResolvedValue({ count: 1 });
      await svc.remove('t1', 'c1');
      expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
    });

    it('lança NotFoundException quando o estafeta não existe nesse tenant', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue(null);
      await expect(svc.remove('t1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.courier.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('pairCode', () => {
    it('gera id+secret, guarda o hash argon2 e devolve só o display (escrita isolada por tenantId)', async () => {
      const { svc, prisma } = make();
      (generatePairCode as jest.Mock).mockReturnValue({
        id: 'ABCD',
        secret: 'EFGH1234',
        display: 'ABCD-EFGH-1234',
      });
      prisma.courier.updateMany.mockResolvedValue({ count: 1 });
      const res = await svc.pairCode('t1', 'c1');
      expect(argon2.hash).toHaveBeenCalledWith('EFGH1234');
      expect(prisma.courier.updateMany).toHaveBeenCalledWith({
        where: { id: 'c1', tenantId: 't1' },
        data: expect.objectContaining({
          pairId: 'ABCD',
          pairHash: 'hashed-secret',
          pairAttempts: 0,
        }),
      });
      expect(res).toEqual({ display: 'ABCD-EFGH-1234' });
      // nunca deve devolver o segredo em bruto
      expect(res).not.toHaveProperty('secret');
    });

    it('em colisão P2002 do pairId, tenta novamente até 3x e depois desiste', async () => {
      const { svc, prisma } = make();
      (generatePairCode as jest.Mock).mockReturnValue({
        id: 'ABCD',
        secret: 'EFGH1234',
        display: 'ABCD-EFGH-1234',
      });
      prisma.courier.updateMany.mockRejectedValue(p2002());
      await expect(svc.pairCode('t1', 'c1')).rejects.toThrow(
        'Não foi possível gerar o código. Tenta de novo.',
      );
      expect(prisma.courier.updateMany).toHaveBeenCalledTimes(3);
    });

    it('recupera de uma colisão isolada (2ª tentativa é bem-sucedida)', async () => {
      const { svc, prisma } = make();
      (generatePairCode as jest.Mock)
        .mockReturnValueOnce({ id: 'AAAA', secret: 'SEC00001', display: 'AAAA-SEC0-0001' })
        .mockReturnValueOnce({ id: 'BBBB', secret: 'SEC00002', display: 'BBBB-SEC0-0002' });
      prisma.courier.updateMany.mockRejectedValueOnce(p2002()).mockResolvedValueOnce({ count: 1 });
      const res = await svc.pairCode('t1', 'c1');
      expect(prisma.courier.updateMany).toHaveBeenCalledTimes(2);
      expect(res).toEqual({ display: 'BBBB-SEC0-0002' });
    });

    it('lança NotFoundException quando o estafeta não existe nesse tenant (count=0 no updateMany)', async () => {
      const { svc, prisma } = make();
      (generatePairCode as jest.Mock).mockReturnValue({
        id: 'ABCD',
        secret: 'EFGH1234',
        display: 'ABCD-EFGH-1234',
      });
      prisma.courier.updateMany.mockResolvedValue({ count: 0 });
      await expect(svc.pairCode('t1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
      // não deve reter (404 não é P2002) — só 1 tentativa
      expect(prisma.courier.updateMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('unpair', () => {
    it('revoga os refreshTokens do user e limpa os campos pair*', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue({ userId: 'u1' });
      prisma.courier.updateMany.mockResolvedValue({ count: 1 });
      const res = await svc.unpair('t1', 'c1');
      expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
      expect(prisma.courier.updateMany).toHaveBeenCalledWith({
        where: { id: 'c1', tenantId: 't1' },
        data: { pairId: null, pairHash: null, pairExpiresAt: null, pairAttempts: 0 },
      });
      expect(res).toEqual({ ok: true });
    });

    it('lança NotFoundException quando o estafeta não existe nesse tenant', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue(null);
      await expect(svc.unpair('t1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.courier.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('myOrders', () => {
    it('resolve o estafeta por userId+tenantId e filtra os pedidos por tenantId+courierId+status', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.order.findMany.mockResolvedValue([{ id: 'o1' }]);
      const res = await svc.myOrders('u1', 't1');
      expect(prisma.courier.findFirst).toHaveBeenCalledWith({
        where: { userId: 'u1', tenantId: 't1' },
        select: { id: true },
      });
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tenantId: 't1',
            courierId: 'c1',
            status: { in: [OrderStatus.READY, OrderStatus.OUT_FOR_DELIVERY] },
          },
        }),
      );
      expect(res).toEqual([{ id: 'o1' }]);
    });

    it('lança ForbiddenException quando o estafeta não resolve (userId sem Courier nesse tenant)', async () => {
      const { svc, prisma } = make();
      prisma.courier.findFirst.mockResolvedValue(null);
      await expect(svc.myOrders('u-desconhecido', 't1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.findMany).not.toHaveBeenCalled();
    });
  });

  describe('myOrderStatus', () => {
    it('recusa estados fora de OUT_FOR_DELIVERY/COMPLETED com BadRequestException', async () => {
      const { svc, prisma, orders } = make();
      prisma.courier.findFirst.mockResolvedValue({ id: 'c1' });
      await expect(
        svc.myOrderStatus('u1', 't1', 'o1', OrderStatus.PREPARING),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.order.findFirst).not.toHaveBeenCalled();
      expect(orders.updateStatus).not.toHaveBeenCalled();
    });

    it('recusa pedido que não é seu (não pertence ao courier/tenant) com NotFoundException', async () => {
      const { svc, prisma, orders } = make();
      prisma.courier.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.order.findFirst.mockResolvedValue(null);
      await expect(
        svc.myOrderStatus('u1', 't1', 'o-outro', OrderStatus.COMPLETED),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.order.findFirst).toHaveBeenCalledWith({
        where: { id: 'o-outro', tenantId: 't1', courierId: 'c1' },
        select: { id: true },
      });
      expect(orders.updateStatus).not.toHaveBeenCalled();
    });

    it('no caminho válido delega em orders.updateStatus (reutiliza transições + emails + socket)', async () => {
      const { svc, prisma, orders } = make();
      prisma.courier.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.order.findFirst.mockResolvedValue({ id: 'o1' });
      orders.updateStatus.mockResolvedValue({ id: 'o1', status: OrderStatus.OUT_FOR_DELIVERY });
      const res = await svc.myOrderStatus('u1', 't1', 'o1', OrderStatus.OUT_FOR_DELIVERY);
      expect(orders.updateStatus).toHaveBeenCalledWith('t1', 'o1', OrderStatus.OUT_FOR_DELIVERY);
      expect(res).toEqual({ id: 'o1', status: OrderStatus.OUT_FOR_DELIVERY });
    });

    it('lança ForbiddenException quando o estafeta não resolve, antes de validar o estado', async () => {
      const { svc, prisma, orders } = make();
      prisma.courier.findFirst.mockResolvedValue(null);
      await expect(
        svc.myOrderStatus('u-desconhecido', 't1', 'o1', OrderStatus.COMPLETED),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(orders.updateStatus).not.toHaveBeenCalled();
    });
  });
});
