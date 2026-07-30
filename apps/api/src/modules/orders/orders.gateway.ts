import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { UserRole } from '@prisma/client';

function corsOrigins() {
  return (process.env.CORS_ORIGINS ?? 'http://localhost:3002')
    .split(',')
    .map((o) => o.trim());
}

/** Sala por restaurante para difundir encomendas em tempo real ao painel. */
function room(tenantId: string) {
  return `tenant:${tenantId}`;
}

@WebSocketGateway({ cors: { origin: corsOrigins(), credentials: true } })
export class OrdersGateway implements OnGatewayConnection {
  @WebSocketServer() server!: Server;

  constructor(private readonly jwt: JwtService) {}

  /** Valida o JWT do handshake e junta o cliente à sala do seu tenant. */
  async handleConnection(client: Socket) {
    try {
      const token =
        client.handshake.auth?.token ??
        (client.handshake.headers.authorization ?? '').replace('Bearer ', '');
      const payload = await this.jwt.verifyAsync(token, {
        secret: process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret',
      });
      if (!payload?.tenantId) {
        client.disconnect();
        return;
      }
      // o estafeta não tem canal em tempo real na Fase 1 (a app faz polling);
      // a sala do tenant transporta encomendas/reservas de TODOS os clientes.
      if (payload.role === UserRole.COURIER) {
        client.disconnect();
        return;
      }
      client.data.role = payload.role; // usado por disconnectKitchen no desemparelhar
      client.join(room(payload.tenantId));
      // reservas transportam PII do cliente — só front-of-house (nunca a cozinha)
      if (payload.role !== 'KITCHEN') client.join(`${room(payload.tenantId)}:staff`);
    } catch {
      client.disconnect();
    }
  }

  /** Desliga os sockets de cozinha de uma unidade (chamado ao desemparelhar). */
  async disconnectKitchen(tenantId: string) {
    const sockets = await this.server.in(room(tenantId)).fetchSockets();
    for (const s of sockets) {
      if (s.data.role === 'KITCHEN') s.disconnect(true);
    }
  }

  emitNewOrder(tenantId: string, order: unknown) {
    this.server.to(room(tenantId)).emit('order.created', order);
  }

  emitOrderUpdated(tenantId: string, order: unknown) {
    this.server.to(room(tenantId)).emit('order.updated', order);
  }

  emitReservationCreated(tenantId: string, reservation: unknown) {
    this.server.to(`${room(tenantId)}:staff`).emit('reservation.created', reservation);
  }

  emitReservationUpdated(tenantId: string, reservation: unknown) {
    this.server.to(`${room(tenantId)}:staff`).emit('reservation.updated', reservation);
  }
}
