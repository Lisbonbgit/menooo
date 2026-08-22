import { Module, forwardRef } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { OrdersModule } from '../orders/orders.module';

@Module({
  // forwardRef: as encomendas vão precisar do PaymentsService e este precisa do gateway delas
  imports: [forwardRef(() => OrdersModule)],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
