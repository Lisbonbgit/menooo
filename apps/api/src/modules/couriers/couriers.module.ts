import { Module } from '@nestjs/common';
import { CouriersController } from './couriers.controller';
import { CourierOrdersController } from './courier-orders.controller';
import { CouriersService } from './couriers.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrdersModule } from '../orders/orders.module';

@Module({
  imports: [PrismaModule, OrdersModule],
  controllers: [CouriersController, CourierOrdersController],
  providers: [CouriersService],
})
export class CouriersModule {}
